import { createClient } from "npm:@supabase/supabase-js@2";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SITE_ORIGIN = "https://www.swaprus.co.uk";
const supabase = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const corsHeaders = { "Access-Control-Allow-Origin": SITE_ORIGIN, "Access-Control-Allow-Headers": "authorization, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
function reply(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } }); }
class HttpError extends Error { constructor(message: string, readonly status: number) { super(message); } }
class AuthenticationError extends HttpError { constructor(message: string) { super(message, 401); } }

async function notifySwapRusAdmin(subject: string, textBody: string, idempotencyKey?: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) { console.error("RESEND_API_KEY is not configured."); return false; }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      body: JSON.stringify({ from: "SwapRus <notifications@swaprus.co.uk>", to: ["jdmayo@swaprus.co.uk"], subject, text: textBody })
    });
    if (!response.ok) { console.error("Resend failed:", response.status, await response.text()); return false; }
    return true;
  } catch (error) { console.error("Resend error:", error); return false; }
}

async function notifyNewMember(wixMemberId: string, displayName: string, loginEmail?: string, createdDate?: string) {
  const createdAt = Date.parse(createdDate ?? "");
  if (!Number.isFinite(createdAt) || createdAt < Date.now() - 7 * 24 * 60 * 60 * 1000 || createdAt > Date.now() + 60_000) return;
  const { error } = await supabase.from("member_signup_notifications").insert({ wix_member_id: wixMemberId });
  if (error?.code === "23505") return;
  if (error) throw error;
  const sent = await notifySwapRusAdmin("New member joined SwapRus", "A new approved member has joined SwapRus.\n\nName: " + displayName + "\nEmail: " + (loginEmail ?? "Not provided by Wix") + "\nJoined: " + createdDate + "\n\nAdmin inbox: https://www.swaprus.co.uk/support-admin.html", "swaprus-member-signup-" + wixMemberId);
  if (!sent) await supabase.from("member_signup_notifications").delete().eq("wix_member_id", wixMemberId);
}

async function findLocalProfile(wixMemberId: string) {
  const { data, error } = await supabase.from("profiles")
    .select("id").eq("wix_member_id", wixMemberId).maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

async function findAuthUserId(email: string) {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const user = data.users.find((u) => u.email === email);
    if (user) return user.id;
    if (data.users.length < 1000) break;
  }
  return null;
}

async function createLocalProfile(wixMemberId: string, displayName = "SwapRus member", member?: { loginEmail?: string; createdDate?: string }) {
  const existingId = await findLocalProfile(wixMemberId);
  if (existingId) return existingId;

  const email = `${wixMemberId}@members.swaprus.invalid`;
  const created = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: `${crypto.randomUUID()}Aa9!${crypto.randomUUID()}`,
      email_confirm: true,
      user_metadata: { display_name: displayName }
    })
  });

  let userId: string;
  if (created.ok) {
    userId = (await created.json()).id;
  } else {
    // Another request may have created the profile while this request was creating the Auth user.
    const concurrentProfileId = await findLocalProfile(wixMemberId);
    if (concurrentProfileId) return concurrentProfileId;

    // Auth may have created the user even if the response was lost, or this may be a duplicate.
    const existingAuthUserId = await findAuthUserId(email);
    if (existingAuthUserId) {
      userId = existingAuthUserId;
    } else {
      const failureText = await created.text();
      let failureCode = "unknown";
      try {
        const detail = JSON.parse(failureText);
        failureCode = String(detail.code ?? detail.error ?? "unknown").slice(0, 80);
      } catch {}
      console.error("Supabase Auth member creation failed:", created.status, failureCode);
      throw new Error("Could not initialise the member profile.");
    }
  }

  const { error: profileError } = await supabase.from("profiles").upsert(
    { id: userId, wix_member_id: wixMemberId, display_name: displayName },
    { onConflict: "id" }
  );
  if (profileError) {
    // A concurrent request may have won the unique wix_member_id insert.
    const concurrentProfileId = await findLocalProfile(wixMemberId);
    if (concurrentProfileId) return concurrentProfileId;
    throw profileError;
  }

  await notifyNewMember(wixMemberId, displayName, member?.loginEmail, member?.createdDate);
  return userId;
}

async function getIdentity(req: Request) {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new AuthenticationError("Sign in to SwapRus first.");
  const response = await fetch("https://www.wixapis.com/members/v1/members/my?fieldsets=FULL", { headers: { Authorization: token } });
  if (!response.ok) throw new AuthenticationError("Your SwapRus login could not be verified. Please sign in again.");
  const member = (await response.json()).member;
  const wixMemberId = member?._id ?? member?.id;
  if (!wixMemberId || member.status !== "APPROVED") throw new AuthenticationError("An approved SwapRus member account is required.");
  const id = await createLocalProfile(wixMemberId, member.profile?.nickname ?? "SwapRus member", member);
  return { id, wixMemberId, wixToken: token };
}

async function getListing(listingId: string, token: string) {
  if (!listingId || listingId.length > 128) throw new HttpError("A valid listing is required.", 400);
  const url = new URL(`https://www.wixapis.com/wix-data/v2/items/${encodeURIComponent(listingId)}`);
  url.searchParams.set("dataCollectionId", "SwapListings");
  const response = await fetch(url, { headers: { Authorization: token } });
  if (response.status === 401 || response.status === 403) throw new AuthenticationError("Your SwapRus login could not be verified. Please sign in again.");
  if (response.status === 404) throw new HttpError("The listing could not be verified.", 404);
  if (!response.ok) throw new Error("Wix listing service is temporarily unavailable.");
  const item = (await response.json())?.dataItem?.data;
  if (!item?._owner) throw new HttpError("The listing owner could not be verified.", 404);
  return item;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  if (req.headers.get("origin") && req.headers.get("origin") !== SITE_ORIGIN) return reply({ error: "Origin not allowed" }, 403);
  try {
    const user = await getIdentity(req);
    const input = await req.json();
    const action = input?.action;

    if (action === "create_support_ticket") {
      const categories = ["Account", "Listings", "Buying or selling", "Swap offers", "Messages", "Payments or membership", "Safety or report", "Other"];
      const category = String(input.category ?? "");
      const subject = String(input.subject ?? "").trim();
      const message = String(input.message ?? "").trim();
      if (!categories.includes(category)) return reply({ error: "Choose a valid support topic." }, 400);
      if (subject.length < 5 || subject.length > 120) return reply({ error: "Your subject must be between 5 and 120 characters." }, 400);
      if (message.length < 20 || message.length > 5000) return reply({ error: "Your message must be between 20 and 5,000 characters." }, 400);
      const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const { count, error: rateError } = await supabase.from("support_tickets").select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("created_at", since);
      if (rateError) throw rateError;
      if ((count ?? 0) >= 5) return reply({ error: "You've sent several support requests recently. Please try again later." }, 429);
      const { data: ticket, error: ticketError } = await supabase.from("support_tickets").insert({ user_id: user.id, category, subject, message }).select("id, status, created_at").single();
      if (ticketError) throw ticketError;
      await notifySwapRusAdmin("New support request on SwapRus", "A member submitted a support request.\n\nTicket: " + ticket.id + "\nCategory: " + category + "\nSubject: " + subject + "\n\nMessage:\n" + message + "\n\nAdmin inbox: https://www.swaprus.co.uk/support-admin.html");
      return reply({ ticket: { reference: ticket.id, status: ticket.status, createdAt: ticket.created_at } }, 201);
    }


    if (action === "start_listing_conversation") {
      const listingId = String(input.listingId ?? "");
      const listing = await getListing(listingId, user.wixToken);
      if (listing._owner === user.wixMemberId) return reply({ error: "This is your own listing." }, 400);
      const otherId = await createLocalProfile(listing._owner, listing.sellerName ?? "SwapRus member");
      const { data: memberships, error } = await supabase.from("conversation_members").select("conversation_id").eq("user_id", user.id);
      if (error) throw error;
      for (const row of memberships ?? []) {
        const { data: found } = await supabase.from("conversation_members").select("user_id").eq("conversation_id", row.conversation_id).eq("user_id", otherId).maybeSingle();
        if (found) return reply({ conversationId: row.conversation_id });
      }
      const { data: conversation, error: createError } = await supabase.from("conversations").insert({}).select("id").single();
      if (createError) throw createError;
      const { error: memberError } = await supabase.from("conversation_members").insert([
        { conversation_id: conversation.id, user_id: user.id },
        { conversation_id: conversation.id, user_id: otherId }
      ]);
      if (memberError) throw memberError;
      return reply({ conversationId: conversation.id });
    }

    if (action === "list_conversations") {
      const { data: memberships, error } = await supabase.from("conversation_members").select("conversation_id").eq("user_id", user.id);
      if (error) throw error;
      const conversations = [];
      for (const item of memberships ?? []) {
        const { data: participants } = await supabase.from("conversation_members").select("user_id").eq("conversation_id", item.conversation_id);
        const otherId = (participants ?? []).find((p) => p.user_id !== user.id)?.user_id;
        const { data: otherProfile } = otherId ? await supabase.from("profiles").select("wix_member_id, display_name, avatar_path").eq("id", otherId).maybeSingle() : { data: null };
        const { data: latest } = await supabase.from("messages").select("body, created_at, sender_id").eq("conversation_id", item.conversation_id).order("created_at", { ascending: false }).limit(1).maybeSingle();
        conversations.push({ conversationId: item.conversation_id, otherMember: otherProfile, latestMessage: latest });
      }
      return reply({ conversations, currentUserId: user.id });
    }

    if (action === "send_message") {
      const conversationId = String(input.conversationId ?? "");
      const body = String(input.body ?? "").trim();
      if (!conversationId || body.length < 1 || body.length > 5000) return reply({ error: "Enter a message of up to 5,000 characters." }, 400);
      const { data: member, error } = await supabase.from("conversation_members").select("conversation_id").eq("conversation_id", conversationId).eq("user_id", user.id).maybeSingle();
      if (error) throw error;
      if (!member) return reply({ error: "You are not a member of this conversation." }, 403);
      const { data: message, error: messageError } = await supabase.from("messages").insert({ conversation_id: conversationId, sender_id: user.id, body }).select("id, conversation_id, sender_id, body, created_at").single();
      if (messageError) throw messageError;
      await supabase.from("conversations").update({ last_message_at: message.created_at }).eq("id", conversationId);
      return reply({ message });
    }

    if (action === "get_messages") {
      const conversationId = String(input.conversationId ?? "");
      const { data: member, error } = await supabase.from("conversation_members").select("conversation_id").eq("conversation_id", conversationId).eq("user_id", user.id).maybeSingle();
      if (error) throw error;
      if (!member) return reply({ error: "You are not a member of this conversation." }, 403);
      const { data, error: readError } = await supabase.from("messages").select("id, sender_id, body, created_at").eq("conversation_id", conversationId).order("created_at", { ascending: true }).limit(100);
      if (readError) throw readError;
      return reply({ messages: (data ?? []).map((m) => ({ ...m, isMine: m.sender_id === user.id })) });
    }

    if (action === "create_swap_offer") {
      const listingId = String(input.listingId ?? "");
      const listing = await getListing(listingId, user.wixToken);
      if (!["Swap", "Swap or Sell"].includes(listing.listingType)) return reply({ error: "This listing is not accepting swap offers." }, 400);
      if (listing._owner === user.wixMemberId) return reply({ error: "You cannot make an offer on your own listing." }, 400);
      const ownerId = await createLocalProfile(listing._owner, listing.sellerName ?? "SwapRus member");
      const offeredListingId = input.offeredListingId ? String(input.offeredListingId) : null;
      if (offeredListingId) {
        const offered = await getListing(offeredListingId, user.wixToken);
        if (offered._owner !== user.wixMemberId) return reply({ error: "You can only offer one of your own listings." }, 403);
        if (!["Swap", "Swap or Sell"].includes(offered.listingType)) return reply({ error: "Your offered listing must also be available for swapping." }, 400);
      }
      const cash = Number(input.cashAdjustmentPence ?? 0);
      const message = input.message == null ? null : String(input.message).trim();
      if (!Number.isInteger(cash) || Math.abs(cash) > 100000000 || (message && message.length > 2000)) return reply({ error: "Check the offer details." }, 400);
      if (!offeredListingId && cash === 0 && !message) return reply({ error: "Add a listing, cash adjustment or message to your offer." }, 400);
      const { data, error } = await supabase.from("swap_offers").insert({ listing_id: listingId, listing_owner_id: ownerId, proposer_id: user.id, offered_listing_id: offeredListingId, cash_adjustment_pence: cash, message, status: "pending" }).select("id, listing_id, listing_owner_id, proposer_id, offered_listing_id, cash_adjustment_pence, message, status, created_at").single();
      if (error) throw error;
      return reply({ offer: data }, 201);
    }

    if (action === "list_swap_offers") {
      const { data, error } = await supabase.from("swap_offers").select("id, listing_id, listing_owner_id, proposer_id, offered_listing_id, cash_adjustment_pence, message, status, created_at, updated_at").or(`proposer_id.eq.${user.id},listing_owner_id.eq.${user.id}`).order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      return reply({ offers: (data ?? []).map((o) => ({ ...o, canAccept: o.listing_owner_id === user.id, canWithdraw: o.proposer_id === user.id })), currentUserId: user.id });
    }

    if (action === "update_swap_offer") {
      const offerId = String(input.offerId ?? "");
      const nextStatus = String(input.status ?? "");
      if (!["accepted", "declined", "withdrawn"].includes(nextStatus)) return reply({ error: "Invalid offer status." }, 400);
      const { data: offer, error } = await supabase.from("swap_offers").select("id, listing_owner_id, proposer_id, status").eq("id", offerId).maybeSingle();
      if (error) throw error;
      if (!offer) return reply({ error: "Offer not found." }, 404);
      if (["accepted", "declined"].includes(nextStatus) && offer.listing_owner_id !== user.id) return reply({ error: "Only the listing owner can accept or decline this offer." }, 403);
      if (nextStatus === "withdrawn" && offer.proposer_id !== user.id) return reply({ error: "Only the person who made the offer can withdraw it." }, 403);
      if (offer.status !== "pending") return reply({ error: "This offer is no longer pending." }, 409);
      const { data, error: updateError } = await supabase.from("swap_offers").update({ status: nextStatus, updated_at: new Date().toISOString() }).eq("id", offerId).eq("status", "pending").select("id, status, updated_at").maybeSingle();
      if (updateError) throw updateError;
      if (!data) return reply({ error: "The offer has already changed." }, 409);
      return reply({ offer: data });
    }


    if (action === "get_bump_balance") {
      const { data, error } = await supabase.from("bump_balances")
        .select("purchased_credits, monthly_credits, monthly_period_start, monthly_period_end")
        .eq("user_id", user.id).maybeSingle();
      if (error) throw error;
      return reply({ balance: data ?? { purchased_credits: 0, monthly_credits: 0 } });
    }

    if (action === "confirm_bump_purchase") {
      const packPlans = {
        "0e0abffa-8c9f-4db4-ae8f-3ca17a27f852": 5,
        "ca2d0b3b-7eed-47dc-a130-f5f623adeafe": 15,
        "9f3119dd-1940-42ec-b6c0-5468eb46fb9c": 30
      };
      const planId = String(input.planId ?? "");
      const quantity = packPlans[planId];
      if (!quantity) return reply({ error: "Unknown bump pack." }, 400);
      const url = new URL("https://www.wixapis.com/pricing-plans/v2/member/orders");
      url.searchParams.set("planIds", planId);
      url.searchParams.set("orderStatuses", "ACTIVE");
      url.searchParams.set("paymentStatuses", "PAID");
      url.searchParams.set("limit", "50");
      const response = await fetch(url, { headers: { Authorization: user.wixToken } });
      if (!response.ok) throw new Error("Wix could not verify the bump pack payment yet.");
      const orders = (await response.json()).orders ?? [];
      const paid = orders.filter((o) => o.planId === planId && o.status === "ACTIVE" && o.lastPaymentStatus === "PAID" && o.type === "ONLINE");
      if (!paid.length) return reply({ confirmed: false, message: "Payment has not been confirmed yet. Refresh this page in a moment." });
      const results = [];
      for (const order of paid) {
        const { data, error } = await supabase.rpc("service_add_purchased_bumps", {
          p_user_id: user.id,
          p_quantity: quantity,
          p_payment_reference: order.id
        });
        if (error) throw error;
        results.push(data);
      }
      const { data: balance, error: balanceError } = await supabase.from("bump_balances")
        .select("purchased_credits, monthly_credits").eq("user_id", user.id).maybeSingle();
      if (balanceError) throw balanceError;
      return reply({ confirmed: true, added: results.length * quantity, balance });
    }

    if (action === "sync_plus_bumps") {
      const plusPlanId = "9ac81002-4c69-487b-aa0f-cdcb087c57be";
      const url = new URL("https://www.wixapis.com/pricing-plans/v2/member/orders");
      url.searchParams.set("planIds", plusPlanId);
      url.searchParams.set("orderStatuses", "ACTIVE");
      url.searchParams.set("paymentStatuses", "PAID");
      url.searchParams.set("limit", "50");
      const response = await fetch(url, { headers: { Authorization: user.wixToken } });
      if (!response.ok) throw new Error("Wix could not verify your Plus membership.");
      const orders = (await response.json()).orders ?? [];
      const order = orders.find((o) => o.planId === plusPlanId && o.status === "ACTIVE" && o.lastPaymentStatus === "PAID");
      if (!order) return reply({ activePlus: false, granted: false });
      const periodStart = order.currentCycle?.startedDate ?? order.startDate;
      const periodEnd = order.currentCycle?.endedDate ?? order.endDate;
      if (!periodStart || !periodEnd) return reply({ activePlus: true, granted: false, message: "Your Plus billing period is being refreshed. Please check again shortly." });
      const { data: grant, error } = await supabase.rpc("service_grant_plus_monthly_bumps", {
        p_user_id: user.id,
        p_period_start: String(periodStart).slice(0, 10),
        p_period_end: String(periodEnd).slice(0, 10)
      });
      if (error) throw error;
      const { data: balance, error: balanceError } = await supabase.from("bump_balances")
        .select("purchased_credits, monthly_credits, monthly_period_start, monthly_period_end")
        .eq("user_id", user.id).maybeSingle();
      if (balanceError) throw balanceError;
      return reply({ activePlus: true, granted: !grant?.duplicate, balance });
    }

    if (action === "use_bump") {
      const listingId = String(input.listingId ?? "");
      const idempotencyKey = String(input.idempotencyKey ?? "");
      if (!idempotencyKey || idempotencyKey.length > 100) return reply({ error: "A valid bump request key is required." }, 400);
      const listing = await getListing(listingId, user.wixToken);
      if (listing._owner !== user.wixMemberId) return reply({ error: "You can only bump your own listings." }, 403);
      const reference = listingId + ":" + idempotencyKey;
      const { data, error } = await supabase.rpc("service_consume_bump_credit", {
        p_user_id: user.id,
        p_listing_reference: reference
      });
      if (error) throw error;
      if (!data?.duplicate) {
        const wixUrl = `https://www.wixapis.com/wix-data/v2/items/${encodeURIComponent(listingId)}`;
        const patchBody = {
          dataCollectionId: "SwapListings",
          patch: {
            dataItemId: listingId,
            fieldModifications: [{
              fieldPath: "lastBumpedAt",
              action: "SET_FIELD",
              setFieldOptions: { value: { $date: new Date().toISOString() } }
            }]
          }
        };
        const bumped = await fetch(wixUrl, {
          method: "PATCH",
          headers: { Authorization: user.wixToken, "Content-Type": "application/json" },
          body: JSON.stringify(patchBody)
        });
        if (!bumped.ok) {
          await supabase.rpc("service_refund_bump_credit", {
            p_user_id: user.id,
            p_listing_reference: reference
          });
          throw new Error("The listing could not be bumped. Your credit has been returned.");
        }
      }
      return reply({ bump: data });
    }

    return reply({ error: "Unknown action." }, 400);
  } catch (error) {
    console.error("SwapRus API error:", error);
    if (error instanceof HttpError) return reply({ error: error.message }, error.status);
    return reply({ error: "Something went wrong. Please try again." }, 500);
  }
});