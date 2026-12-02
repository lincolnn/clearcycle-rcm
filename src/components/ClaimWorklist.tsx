import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

interface Rate { reference: string; originator: string; payee: string; service: string; start: string; end: string; centsPerUnit: number }
interface Row {
  notice?: { claim:string; line:string; amountCents:number; received:string; rule:{citation:string;calendarDaysFromReceipt:number} };
  appealPaid?:number; filingDeadline?:string; appealRecoveryId?:string;
  rate?: Rate; expectedCents?: number;
  key: string; claimId: string; payer: string; stage: string; status: string; nextAction: string;
  version: number; owner: string; due: string; blocker: string; history: string[]; lineId?: string;
  trace?: string; contractRef?: string; adjustmentEvidence?: string; priorAuthId?: string; denialId?: string;
  allowedCents?: number; paidCents?: number; patientCents?: number; otherReductionCents?: number;
}
interface Worklist { rates: Rate[]; rows: Row[]; totals: { identified: number; disputed: number; recovered: number } }
const currency = (value: number) => (value / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const field = "mt-1 block w-full rounded-lg border border-line-soft bg-white px-3 py-2";
const button = "rounded-lg bg-ink px-4 py-2 text-white disabled:opacity-50 cursor-pointer";
const base = "/api/payment-reconciliation/";
async function post(path: string, body: unknown, raw835 = false) {
  const response = await fetch(base + path, { method: "POST", headers: { "Content-Type": raw835 ? "application/edi-x12" : "application/json" }, body: raw835 ? String(body) : JSON.stringify(body) });
  if (!(response.headers.get("content-type") || "").includes("application/json")) throw new Error("Request failed. Check the file size and connection.");
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Request failed.");
  return result;
}

export default function ClaimWorklist({ reviewing, openReview }: { reviewing: boolean; openReview: () => void }) {
  const [data, setData] = useState<Worklist>();
  const [originalTrace, setOriginalTrace] = useState("");
  const [selected, select] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  const load = useCallback(async (signal?: AbortSignal) => {
    const current = ++version.current;
    const response = await fetch(base + "worklist", { signal });
    if (!response.ok) throw new Error("Could not load the claim worklist.");
    const result: Worklist = await response.json();
    if (current === version.current) setData(result);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    if (!reviewing) void load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [load, reviewing]);
  async function update(work: () => Promise<string>) {
    setBusy(true); setError(""); setNotice("");
    try { const message = await work(); await load(); setNotice(message); }
    catch (e) { setError(e instanceof Error ? e.message : "Update failed."); }
    finally { setBusy(false); }
  }
  function save(e: FormEvent<HTMLFormElement>, row: Row, submission = false) {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    void update(async () => {
      if (submission) { await post("submission", { key: row.key, reference: values.reference }); return "Payer submission recorded."; }
      await post("assignment", { key: row.key, assignment: values, version: row.version }); return "Assignment saved.";
    });
  }
  const active = data?.rows.find(r => r.key === selected);
  return <section className="mx-auto max-w-6xl space-y-6 p-6 lg:p-10 pb-24">
    <header><h1 className="font-display text-4xl">Claim Worklist</h1>
      <p className="mt-2 text-ink-2">Track authorizations, denials, and payments through payer follow-up.</p></header>
    {data && <dl className="grid grid-cols-3 gap-3">{Object.entries(data.totals).map(([name, value]) =>
      <div key={name} className="rounded-xl border border-line-soft bg-white p-4"><dt className="capitalize text-ink-2">{name}</dt>
        <dd className="text-2xl font-medium">{currency(value)}</dd></div>)}</dl>}
    <details className="rounded-xl border border-line-soft bg-white p-4"><summary className="cursor-pointer font-medium">Denial intake</summary>
      <label>Import denial notice JSON<input className={field} type="file" accept=".json" disabled={busy} onChange={e => {
        const file = e.target.files?.[0]; e.target.value = "";
        if (file) void update(async () => {
          const r = await post("denials/import", JSON.parse(await file.text())); select("denial:" + r.id); return "Denial notice imported.";
        });
      }}/></label><a className="underline" download href="/examples/denial-notice.json">Sample denial notice</a> · <a className="underline" download href="/examples/appeal-payment.835">Sample appeal payment</a>
    </details>
    <details className="rounded-xl border border-line-soft bg-white p-4"><summary className="cursor-pointer font-medium">Contract rates ({data?.rates.length ?? 0})</summary>
      <p className="my-2 text-sm">Import rates before the initial 835. Matching uses payer originator, payee, service with modifiers, service date and paid units.</p>
      <label>Import fee schedule JSON<input type="file" className={field} accept=".json" disabled={busy} onChange={e => {
        const file = e.target.files?.[0]; e.target.value = "";
        if (file) void update(async () => {
          const result = await post("rates", JSON.parse(await file.text()));
          return `Added ${result.added} rates. Skipped ${result.duplicates} duplicates.`;
        });
      }}/></label>
      <p className="mt-2 text-sm"><a className="underline" download href="/examples/fee-schedule.json">Sample fee schedule</a> · <a className="underline" download href="/examples/contract-payment.835">Sample contract payment</a> · <a className="underline" download href="/examples/contract-recovery.835">Sample contract recovery</a></p>
      <ul className="mt-2 text-sm">{data?.rates.map(r => <li key={JSON.stringify([r.originator,r.payee,r.service,r.start])}>{r.reference} · {r.service} · {currency(r.centsPerUnit)} per unit · {r.start} through {r.end} · {r.originator} / {r.payee}</li>)}</ul>
    </details>
    <div className="rounded-xl border border-line-soft bg-white p-4">
      <label className="mb-3 block text-sm">835 payment type
        <select className={field} value={originalTrace} onChange={e => setOriginalTrace(e.target.value)}>
          <option value="">Initial adjudication</option>
          {[...new Set(data?.rows.filter(r => r.trace && ["disputed", "recovered"].includes(r.status)).map(r => r.trace!))].map(trace =>
            <option key={trace} value={trace}>Recovery against {trace}</option>)}
        </select></label>
      <label className="block font-medium">Import remittance JSON or X12 835
        <input className="block mt-2 text-sm file:rounded-lg file:border file:border-line-soft file:mr-3 file:px-3 file:py-1" type="file" accept=".json,.835,.edi,.x12,.txt,application/json,application/edi-x12,text/plain" disabled={busy}
          onChange={e => { const file = e.target.files?.[0]; e.target.value = "";
            if (file) void update(async () => {
              if (file.size > 2 * 1024 * 1024) throw new Error("Remittance exceeds the 2 MB upload limit.");
              const contents = await file.text();
              const raw835 = !contents.trimStart().startsWith("{");
              const path = "import/835" + (originalTrace ? "?originalTrace=" + encodeURIComponent(originalTrace) : "");
              const result = raw835 ? await post(path, contents, true) : await post("import", JSON.parse(contents));
              return `Imported ${result.imported} lines. Skipped ${result.duplicates} duplicates.`;
            });
          }}/></label>
      <div className="mt-3 flex gap-4 text-sm underline"><a download href="/examples/remittance.json">Sample remittance</a><a download href="/examples/recovery.json">Sample recovery</a><a download href="/examples/remittance.835">Sample 835 payment</a><a download href="/examples/recovery.835">Sample 835 recovery</a></div>
    </div>
    {error && <p role="alert" className="text-red-800">{error}</p>}{notice && <p role="status">{notice}</p>}
    <div className="overflow-auto rounded-xl border border-line-soft bg-white"><table className="w-full text-left text-sm">
      <thead className="bg-cream-50"><tr>{["Claim or case", "Workflow", "Status", "Owner", "Due"].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead>
      <tbody>{data?.rows.map(r => <tr key={r.key} className="border-t border-line-soft"><td className="p-3">
        <button onClick={() => select(r.key)} className="font-medium underline cursor-pointer">{r.claimId}{r.lineId && " / " + r.lineId}</button>
        <div className="text-ink-3">{r.payer}</div></td>{[r.stage, r.status, r.owner || "Unassigned", r.filingDeadline || r.due || "—"].map((x,i) => <td className="p-3" key={i}>{x}</td>)}</tr>)}</tbody></table></div>
    {active && <article key={active.key} className="space-y-4 rounded-xl border border-line-soft bg-white p-5 text-sm">
      <h2 className="font-display text-2xl">{active.claimId}{active.lineId && " / " + active.lineId}</h2>
      <p>{active.nextAction}</p>
      {active.notice && <div className="space-y-3">
        <p>Filing deadline <strong>{active.filingDeadline}</strong> · {active.notice.rule.calendarDaysFromReceipt} calendar days after receipt on {active.notice.received} · {active.notice.rule.citation}</p>
        <p>Claim {active.notice.claim} / {active.notice.line} · Appeal payments {currency(active.appealPaid ?? 0)} of {currency(active.notice.amountCents)}</p>
        {["discovered","rejected","drafting"].includes(active.status) && <button className={button} disabled={busy} onClick={() => void update(async () => {
          await post("denials/" + active.claimId + "/draft",{}); return "Appeal queued for review."; })}>Prepare appeal</button>}
        {active.status === "awaiting_approval" && <button className={button} onClick={openReview}>Review appeal</button>}
        {["approved","sent","awaiting_payer"].includes(active.status) && <form key={active.status} className="flex items-end gap-3" onSubmit={e => {
          e.preventDefault(); const values = Object.fromEntries(new FormData(e.currentTarget));
          void update(async () => { await post("denials/" + active.claimId + (active.status === "approved" ? "/submit" : "/response"),values); return "Appeal history updated."; });
        }}>
          <label>Event date<input className={field} type="date" name="date" required defaultValue={new Date().toISOString().slice(0,10)}/></label>
          <label>Payer reference<input className={field} name="reference" required maxLength={180}/></label>
          {active.status !== "approved" && <label>Payer decision<select className={field} name="outcome"><option value="pending">Pending</option><option value="won">Won</option><option value="lost">Lost</option></select></label>}
          <button className={button} disabled={busy}>{active.status === "approved" ? "Record appeal submission" : "Record payer response"}</button>
        </form>}
        {active.status === "won" && data?.rows.filter(r => r.stage === "Payment" && r.status === "reconciled" && !r.appealRecoveryId &&
          r.claimId === active.notice?.claim && r.lineId === active.notice.line && r.payer === active.payer && (r.paidCents ?? 0) > 0).map(r =>
          <button key={r.key} className={button} disabled={busy} onClick={() => void update(async () => {
            await post("denials/" + active.claimId + "/payment",{key:r.key}); return "Appeal payment matched.";
          })}>Match {currency(r.paidCents!)} from {r.trace}</button>)}
      </div>}
      {active.stage === "Payment" && <div className="space-y-1"><p>Allowed {currency(active.allowedCents!)} · Paid {currency(active.paidCents!)} · Patient {currency(active.patientCents!)} · Other reductions {currency(active.otherReductionCents!)}</p>
        {active.rate && <p>Contract {active.rate.reference} · Expected {currency(active.expectedCents!)} · {currency(active.rate.centsPerUnit)} per unit</p>}
        <p>Remittance {active.trace} · Allowance source {active.contractRef || "missing"} · Adjustments {active.adjustmentEvidence || "missing"}</p>
        {active.priorAuthId && <p>Authorization reference {active.priorAuthId}</p>}{active.denialId && <p>Denial reference {active.denialId}</p>}</div>}
      {active.stage === "Prior authorization" && active.status === "denied" &&
        <button className={button} disabled={busy} onClick={() => void update(async () => {
          const handoff = await post("handoff", { priorAuthId: active.claimId });
          select("denial:" + handoff.denialId); return "Denial case opened.";
        })}>Open denial case</button>}
      {active.status === "draft pending" && <button className={button} onClick={openReview}>Review dispute</button>}
      {active.status === "draft approved" && <form className="flex items-end gap-3" onSubmit={e => save(e, active, true)}>
        <label>Payer submission reference<input className={field} required maxLength={120} name="reference"/></label><button className={button} disabled={busy}>Record submission</button></form>}
      <form key={active.version} className="flex flex-wrap items-end gap-3" onSubmit={e => save(e, active)}>
        <label>Owner<input className={field} name="owner" maxLength={80} defaultValue={active.owner}/></label>
        <label>Due date<input className={field} type="date" name="due" defaultValue={active.due}/></label>
        <label>Blocker<input className={field} name="blocker" maxLength={200} defaultValue={active.blocker}/></label>
        <button className={button} disabled={busy}>Save assignment</button></form>
      <h3 className="font-medium">Case history</h3><ul className="list-disc pl-5">{active.history.map((note,i) => <li key={i}>{note}</li>)}</ul>
    </article>}
  </section>;
}
