import { useEffect, useState, type FormEvent } from "react";

const endpoint = "/api/eligibility-verification/live";
const fields = [
  ["payerId", "Stedi payer ID"], ["memberId", "Subscriber member ID"],
  ["firstName", "Subscriber first name"], ["lastName", "Subscriber last name"],
  ["dateOfBirth", "Date of birth"], ["serviceDate", "Visit date"], ["serviceCode", "Service type code (STC)"],
];

export default function LiveEligibility() {
  const [practice, setPractice] = useState("");
  const [message, setMessage] = useState("Checking Stedi configuration…");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const config = await response.json();
      setPractice(config.practice ?? "");
      setMessage(config.enabled ? "" : "Configure the Stedi key, provider NPI and practice ID on the server to enable live checks.");
    }).catch(() => { if (!controller.signal.aborted) setMessage("Could not load Stedi configuration."); });
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setMessage("Waiting for the payer…");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const report = await response.json();
      setMessage(response.ok ? `${report.status.replaceAll("_", " ")} · ${report.reason} Stedi reference ${report.id}` : report.error);
    } catch {
      setMessage("The result was unavailable. Check Stedi before retrying.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="mb-6 rounded-lg border border-line-soft bg-white p-4">
    <h2 className="font-medium text-ink-1">Live subscriber coverage</h2>
    {practice && <form onSubmit={submit} onChange={() => setMessage("")} autoComplete="off">
      <p className="my-2 text-sm">Request eligibility from Stedi for {practice}.</p>
      <fieldset disabled={busy} className="grid grid-cols-2 gap-3">
        {fields.map(([name, label]) => <label key={name} className="text-sm">{label}
          <input required name={name} type={["dateOfBirth", "serviceDate"].includes(name) ? "date" : "text"}
            maxLength={name === "serviceCode" ? 3 : 80} pattern={name === "serviceCode" ? "[A-Z0-9]{1,3}" : undefined}
            className="block w-full rounded border border-line-soft px-2 py-1" />
        </label>)}
        <button type="submit" className="self-end rounded bg-ink-1 px-3 py-2 text-cream-50">Check coverage with Stedi</button>
      </fieldset>
    </form>}
    <p role="status" className="mt-2 text-sm">{message}</p>
  </section>;
}
