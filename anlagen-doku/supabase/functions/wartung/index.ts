// Nimmt ein Wartungsprotokoll als PDF entgegen und mailt es an die Firma.
// Secrets (dieselben wie beim Arbeitsschein): RESEND_API_KEY, FIRMEN_EMAIL, optional ABSENDER_WARTUNG
// SUPABASE_URL und SUPABASE_ANON_KEY stellt Supabase selbst bereit.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const antwort = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const zeile = (v: unknown, max = 200) => String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return antwort(405, { error: "Nur POST erlaubt." });
  try {
    // Nur angemeldete, freigeschaltete Mitarbeiter
    const url = Deno.env.get("SUPABASE_URL")!;
    const kopf = {
      apikey: Deno.env.get("SUPABASE_ANON_KEY")!,
      Authorization: req.headers.get("Authorization") ?? "",
      "Content-Type": "application/json",
    };
    const user = await fetch(`${url}/auth/v1/user`, { headers: kopf });
    if (!user.ok) return antwort(401, { error: "Bitte neu anmelden." });
    const mitglied = await fetch(`${url}/rest/v1/rpc/is_member`, { method: "POST", headers: kopf, body: "{}" });
    if (!mitglied.ok || (await mitglied.json()) !== true) return antwort(403, { error: "Keine Berechtigung." });

    const s = await req.json();
    if (typeof s.pdf !== "string" || !s.pdf.startsWith("JVBERi")) return antwort(400, { error: "PDF fehlt." });
    if (s.pdf.length > 8_000_000) return antwort(413, { error: "PDF ist zu groß." });

    // Der Empfänger steht nur hier am Server und kann vom Handy aus nicht geändert werden.
    const mail = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "wartung-" + zeile(s.schluessel, 100), // Wiederholung ergibt keine zweite Mail
      },
      body: JSON.stringify({
        from: Deno.env.get("ABSENDER_WARTUNG") ?? "HSG Wartungen <onboarding@resend.dev>",
        to: [Deno.env.get("FIRMEN_EMAIL")],
        subject: zeile(s.betreff) || "Wartungsprotokoll",
        text: `Wartungsprotokoll im Anhang.\n\nAnlage: ${zeile(s.anlage)}\nDatum: ${zeile(s.datum)}\nMonteur: ${zeile(s.monteur)}\n`,
        attachments: [{ filename: zeile(s.datei, 100) || "Wartungsprotokoll.pdf", content: s.pdf }],
      }),
    });
    // 409: diese Mail wurde schon angenommen, nur die Antwort ging beim ersten Mal verloren
    if (!mail.ok && mail.status !== 409) {
      console.error("Resend", mail.status, await mail.text());
      return antwort(502, { error: "Die E-Mail konnte nicht verschickt werden." });
    }
    return antwort(200, { ok: true });
  } catch (e) {
    console.error(e);
    return antwort(500, { error: "Fehler am Server." });
  }
});
