import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ORIGIN = "https://www.swaprus.co.uk";
const db = createClient(URL, KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const headers = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
};
function send(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });
}
class AuthenticationError extends Error {}
async function identity(req: Request) {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new AuthenticationError("Sign in to SwapRus first.");
  const response = await fetch("https://www.wixapis.com/members/v1/members/my?fieldsets=FULL", { headers: { Authorization: token } });
  if (!response.ok) throw new AuthenticationError("Your SwapRus login could not be verified. Sign in again.");
  const member = (await response.json()).member;
  const wixId = member?._id ?? member?.id;
  if (!wixId || member.status !== "APPROVED") throw new AuthenticationError("An approved SwapRus member account is required.");
  const { data: existing, error } = await db.from("profiles").select("id").eq("wix_member_id", wixId).maybeSingle();
  if (error) throw error;
  let userId = existing?.id;
  if (!userId) {
    const email = wixId + "@members.swaprus.invalid";
    const { data: created, error: createError } = await db.auth.admin.createUser({
      email, password: crypto.randomUUID() + "Aa9!" + crypto.randomUUID().slice(0, 24),
      email_confirm: true, user_metadata: { display_name: member.profile?.nickname ?? "SwapRus member" }
    });
    if (createError) {
      const { data: users, error: listError } = await db.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listError) throw listError;
      userId = users.users.find((u) => u.email === email)?.id;
      if (!userId) throw createError;
    } else userId = created.user.id;
    const { error: profileError } = await db.from("profiles").upsert({
      id: userId, wix_member_id: wixId, display_name: member.profile?.nickname ?? "SwapRus member"
    }, { onConflict: "id" });
    if (profileError) throw profileError;
    await notifyNewMember(wixId, member.profile?.nickname ?? "SwapRus member", member.loginEmail, member.createdDate);
  }
  return { id: userId!, token, wixId };
}
async function notifySwapRusAdmin(subject: string, textBody: string, idempotencyKey?: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) { console.error("RESEND_API_KEY is not configured; admin notification skipped."); return false; }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      body: JSON.stringify({ from: "SwapRus <notifications@swaprus.co.uk>", to: ["jdmayo@swaprus.co.uk"], subject, text: textBody })
    });
    if (!response.ok) { console.error("Resend admin notification failed:", response.status, await response.text()); return false; }
    return true;
  } catch (error) { console.error("Resend admin notification error:", error); return false; }
}

async function notifyNewMember(wixMemberId: string, displayName: string, loginEmail?: string, createdDate?: string) {
  const createdAt = Date.parse(createdDate ?? "");
  if (!Number.isFinite(createdAt) || createdAt < Date.now() - 7 * 24 * 60 * 60 * 1000 || createdAt > Date.now() + 60_000) return;
  const { error } = await db.from("member_signup_notifications").insert({ wix_member_id: wixMemberId });
  if (error?.code === "23505") return;
  if (error) throw error;
  const sent = await notifySwapRusAdmin("New member joined SwapRus", "A new approved member has joined SwapRus.\n\nName: " + displayName + "\nEmail: " + (loginEmail ?? "Not provided by Wix") + "\nJoined: " + createdDate + "\n\nAdmin inbox: https://www.swaprus.co.uk/support-admin.html", "swaprus-member-signup-" + wixMemberId);
  if (!sent) await db.from("member_signup_notifications").delete().eq("wix_member_id", wixMemberId);
}

async function adminAllowed(value: string) {
  if (value.length < 32 || value.length > 200) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  const { data, error } = await db.from("support_admin_keys").select("token_hash")
    .eq("enabled", true);
  if (error) throw error;
  return (data ?? []).some((row) => row.token_hash === hex) ? hex : null;
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (req.method !== "POST") return send({ error: "Method not allowed" }, 405);
  if (req.headers.get("origin") && req.headers.get("origin") !== ORIGIN) return send({ error: "Origin not allowed" }, 403);
  try {
    const member = await identity(req);
    const input = await req.json();
    const action = String(input.action ?? "");
    if (action === "my_tickets") {
      const { data: tickets, error } = await db.from("support_tickets")
        .select("id, category, subject, message, status, created_at, updated_at")
        .eq("user_id", member.id).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      const ids = (tickets ?? []).map((t) => t.id);
      let replies = [];
      if (ids.length) {
        const result = await db.from("support_ticket_replies").select("id, ticket_id, author_role, message, created_at")
          .in("ticket_id", ids).order("created_at", { ascending: true }).limit(500);
        if (result.error) throw result.error;
        replies = result.data ?? [];
      }
      return send({ tickets: (tickets ?? []).map((t) => ({ ...t, replies: replies.filter((r) => r.ticket_id === t.id) })) });
    }
    if (action === "member_reply") {
      const ticketId = String(input.ticketId ?? "");
      const message = String(input.message ?? "").trim();
      if (!ticketId || !message || message.length > 5000) return send({ error: "Enter a message of up to 5,000 characters." }, 400);
      const { data: ticket, error } = await db.from("support_tickets").select("id, status")
        .eq("id", ticketId).eq("user_id", member.id).maybeSingle();
      if (error) throw error;
      if (!ticket) return send({ error: "Support request not found." }, 404);
      if (ticket.status === "closed") return send({ error: "This request is closed. Please open a new request." }, 409);
      const { data, error: insertError } = await db.from("support_ticket_replies")
        .insert({ ticket_id: ticketId, author_id: member.id, author_role: "member", message })
        .select("id, ticket_id, author_role, message, created_at").single();
      if (insertError) throw insertError;
      await db.from("support_tickets").update({ updated_at: new Date().toISOString() }).eq("id", ticketId);
      await notifySwapRusAdmin("New member reply on SwapRus support", "A member has replied to support ticket " + ticketId + ".\n\nReply:\n" + message + "\n\nOpen the admin inbox: https://www.swaprus.co.uk/support-admin.html");
      return send({ reply: data }, 201);
    }
    if (!["admin_list", "admin_reply", "admin_status"].includes(action)) return send({ error: "Unknown action." }, 400);
    const adminHash = await adminAllowed(String(input.adminToken ?? ""));
    if (!adminHash) return send({ error: "Admin access could not be verified." }, 403);
    await db.from("support_admin_keys").update({ admin_wix_member_id: member.wixId })
      .eq("token_hash", adminHash).is("admin_wix_member_id", null);
    const { data: adminRecord, error: adminError } = await db.from("support_admin_keys")
      .select("admin_wix_member_id").eq("token_hash", adminHash).eq("enabled", true).maybeSingle();
    if (adminError) throw adminError;
    if (!adminRecord || adminRecord.admin_wix_member_id !== member.wixId)
      return send({ error: "This admin key is already linked to a different SwapRus account." }, 403);
    if (action === "admin_list") {
      const { data: tickets, error } = await db.from("support_tickets")
        .select("id, user_id, category, subject, message, status, created_at, updated_at")
        .order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      const ids = (tickets ?? []).map((t) => t.id);
      const users = [...new Set((tickets ?? []).map((t) => t.user_id))];
      let replies = [], profiles = [];
      if (ids.length) {
        const r = await db.from("support_ticket_replies").select("id, ticket_id, author_role, message, created_at")
          .in("ticket_id", ids).order("created_at", { ascending: true }).limit(1000);
        if (r.error) throw r.error;
        replies = r.data ?? [];
      }
      if (users.length) {
        const p = await db.from("profiles").select("id, display_name").in("id", users);
        if (p.error) throw p.error;
        profiles = p.data ?? [];
      }
      return send({ tickets: (tickets ?? []).map((t) => ({
        ...t, memberName: profiles.find((p) => p.id === t.user_id)?.display_name ?? "SwapRus member",
        replies: replies.filter((r) => r.ticket_id === t.id)
      })) });
    }
    const ticketId = String(input.ticketId ?? "");
    if (!ticketId) return send({ error: "A support request is required." }, 400);
    if (action === "admin_reply") {
      const message = String(input.message ?? "").trim();
      if (!message || message.length > 5000) return send({ error: "Enter a reply of up to 5,000 characters." }, 400);
      const { data: ticket, error: ticketError } = await db.from("support_tickets").select("id, status").eq("id", ticketId).maybeSingle();
      if (ticketError) throw ticketError;
      if (!ticket) return send({ error: "Support request not found." }, 404);
      const { data, error } = await db.from("support_ticket_replies")
        .insert({ ticket_id: ticketId, author_id: member.id, author_role: "admin", message })
        .select("id, ticket_id, author_role, message, created_at").single();
      if (error) throw error;
      const status = ticket.status === "open" ? "in_progress" : ticket.status;
      const { error: updateError } = await db.from("support_tickets").update({ status, updated_at: new Date().toISOString() }).eq("id", ticketId);
      if (updateError) throw updateError;
      return send({ reply: data, status }, 201);
    }
    const status = String(input.status ?? "");
    if (!["open", "in_progress", "resolved", "closed"].includes(status)) return send({ error: "Choose a valid status." }, 400);
    const { data, error } = await db.from("support_tickets").update({ status, updated_at: new Date().toISOString() })
      .eq("id", ticketId).select("id, status, updated_at").maybeSingle();
    if (error) throw error;
    if (!data) return send({ error: "Support request not found." }, 404);
    return send({ ticket: data });
  } catch (error) {
    console.error("SwapRus support API error:", error);
    if (error instanceof AuthenticationError) return send({ error: error.message }, 401);
    return send({ error: "Something went wrong. Please try again." }, 500);
  }
});