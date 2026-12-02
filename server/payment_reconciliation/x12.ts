// A deliberately bounded 005010X221/A1 reader. Parse and balance the entire
// transaction before passing any service line to the transactional ledger.
import { remittance } from "./agent.ts";

export class Invalid835 extends Error {}
function require835(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Invalid835(message);
}
function amount(value: string | undefined) {
  require835(value && /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(value), "Expected an unsigned dollar amount with at most two decimal places.");
  const [whole, fraction = ""] = value.split(".");
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  require835(Number.isSafeInteger(result) && result <= 1_000_000_000, "835 amount exceeds the supported range.");
  return result;
}
type Segment = string[];
function only(segments: Segment[], tag: string, qualifier?: string) {
  const matches = segments.filter(s => s[0] === tag && (!qualifier || s[1] === qualifier));
  require835(matches.length === 1, `Expected exactly one ${tag}${qualifier ? " " + qualifier : ""} segment.`);
  return matches[0];
}
function loops(segments: Segment[], tag: string) {
  const groups: Segment[][] = [];
  for (const s of segments) {
    if (s[0] === tag) groups.push([]);
    groups.at(-1)?.push(s);
  }
  require835(groups.length, "Missing " + tag + " detail.");
  return groups;
}

export function parse835(raw: string, originalTrace?: string) {
  const input = raw.trim();
  const sep = input[3], end = input[105];
  require835(input.startsWith("ISA") && end && sep !== end && input.slice(0,105).split(sep).length === 17,
    "Invalid fixed-width ISA header or delimiters.");
  require835(input.endsWith(end), "Truncated 835 interchange.");
  const isaOffsets = [3,6,17,20,31,34,50,53,69,76,81,83,89,99,101,103];
  require835(isaOffsets.every(i => input[i] === sep) && new Set([sep,end,input[82],input[104]]).size === 4, "Invalid ISA field widths or delimiters.");
  const segments = input.slice(0,-1).split(end).map(s => s.trim().split(sep));
  const isa = only(segments, "ISA"), gs = only(segments, "GS"), st = only(segments, "ST");
  const se = only(segments, "SE"), ge = only(segments, "GE"), iea = only(segments, "IEA");
  require835(segments[0] === isa && segments[1] === gs && segments[2] === st && segments.at(-3) === se &&
    segments.at(-2) === ge && segments.at(-1) === iea && isa[12] === "00501" && gs[1] === "HP" &&
    /^005010X221(?:A1)?$/.test(gs[8]) && st[1] === "835", "Expected one 5010 835 transaction per interchange.");
  require835(st[2] && st[2] === se[2] && gs[6] && gs[6] === ge[2] && isa[13] && isa[13] === iea[2] &&
    Number(se[1]) === segments.length - 4 && Number(ge[1]) === 1 && Number(iea[1]) === 1, "835 envelope control numbers or counts do not match.");
  const body = segments.slice(3,-3);
  const firstClaim = body.findIndex(s => s[0] === "CLP");
  const header = body.slice(0,firstClaim);
  require835(firstClaim >= 0 && !header.some(s => ["SVC","CAS","AMT"].includes(s[0])), "Unexpected or missing 835 claim detail.");
  const bpr = only(body, "BPR"), trn = only(body, "TRN"), payer = only(body,"N1","PR"), payee = only(body,"N1","PE");
  require835([bpr,trn,payer,payee].every(s => header.includes(s)) && trn[1] === "1" && trn[2] && trn[3] && payer[2] && payee[3] && payee[4],
    "Missing or misplaced payment trace, payer or payee identity.");
  require835(["C","I"].includes(bpr[1]) && bpr[3] === "C" && ["ACH","CHK"].includes(bpr[4]), "Expected an ACH or check credit payment.");
  require835(!body.some(s => ["PLB","TS2","TS3"].includes(s[0]) || (s[0] === "CUR" && s[2] !== "USD")), "Provider adjustments, supplemental summaries and foreign currencies require manual review.");
  const lines = [];
  let transactionPaid = 0;
  for (const claim of loops(body, "CLP")) {
    const clp = claim[0];
    require835(clp[2] === "1" && clp[1] && clp[7], "Only primary processed claims with both claim identifiers are supported.");
    const firstService = claim.findIndex(s => s[0] === "SVC");
    require835(!claim.slice(0,firstService).some(s => s[0] === "CAS"), "Claim-level adjustments require manual allocation.");
    let charged = 0, paid = 0, patient = 0;
    for (const service of loops(claim, "SVC")) {
      const svc = service[0], lineId = only(service,"REF","6R")[2];
      const charge = amount(svc[2]), payment = amount(svc[3]);
      let pr = 0, adjustments = 0;
      const evidence: string[] = [];
      for (const cas of service.filter(s => s[0] === "CAS")) {
        require835(cas.length >= 4 && cas.length <= 20, "Incomplete service adjustment.");
        for (let i = 2; i < cas.length; i += 3) {
          const value = amount(cas[i+1]);
          const code = cas[1] + "-" + cas[i];
          require835(["PR-1","PR-2","PR-3","CO-45"].includes(code), "Unsupported adjustment code. Review the remittance manually.");
          if (cas[1] === "PR") pr += value;
          adjustments += value;
          evidence.push(code + " " + (value / 100).toFixed(2));
        }
      }
      require835(charge === payment + adjustments, "835 service charges, payments and adjustments do not balance.");
      charged += charge; paid += payment; patient += pr;
      const identity = { payer: payer[2], claimId: clp[1], lineId, trace: trn[2],
        x12Identity: { originator: trn[3], payee: payee[3] + ":" + payee[4], payerClaim: clp[7], service: svc[1].split(isa[16]).join(":") } };
      if (originalTrace) {
        require835(payment > 0 && !evidence.length && !service.some(s => s[0] === "AMT" && s[1] === "B6" && amount(s[2]) !== payment),
          "Recovery import requires a positive incremental payment without adjustments.");
        lines.push({ ...identity, kind: "settlement", originalTrace, depositRef: trn[2], paidCents: payment });
      } else {
        const allowance = amount(only(service,"AMT","B6")[2]);
        require835(allowance <= charge, "Reported allowance exceeds the service charge.");
        const dates = service.filter(s => s[0] === "DTM" && s[1] === "472");
        const date = dates.length === 1 && dates[0][2]?.match(/^(\d{4})(\d{2})(\d{2})$/);
        const units = svc[5];
        const pricing = date && units && /^[1-9]\d{0,3}$/.test(units)
          ? { date: date.slice(1).join("-"), units: Number(units), charge } : undefined;
        const paymentDate = bpr[16]?.match(/^(\d{4})(\d{2})(\d{2})$/);
        lines.push({ ...identity, remittedOn: paymentDate?.slice(1).join("-"), pricing, kind: "adjudication", allowedCents: allowance, paidCents: payment, patientCents: pr,
          otherReductionCents: 0, contractRef: "835 AMT B6 (payer-reported allowance)",
          adjustmentEvidence: evidence.join(", ") || "No service adjustments on 835" });
      }
    }
    require835(charged === amount(clp[3]) && paid === amount(clp[4]) && patient === amount(clp[5] || "0"), "835 claim totals do not balance with service lines.");
    transactionPaid += paid;
  }
  require835(transactionPaid === amount(bpr[2]), "835 payment total does not balance with claims.");
  const keys = lines.map(l => JSON.stringify([l.claimId,l.lineId]));
  require835(new Set(keys).size === keys.length, "Repeated claim/service line identifier within this payment.");
  const result = remittance.safeParse({ lines });
  require835(result.success, "Invalid or oversized 835 service-line data.");
  return result.data;
}
