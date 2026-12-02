// Fictional pre-submission reconstruction of the CO-16 case in denials.json.
// These are independent source records. The historical denial is never an input.
export const encounter = {
  id: "DEMO-VISIT-03",
  rendering_provider_id: "DEMO-PROVIDER-03",
  member: "DEMO-MEMBER-03",
  payer: "Juniper Sample Plan",
  service_date: "2026-10-12",
  service: "outpatient therapy",
};

export const requirement = {
  id: "DEMO-JUNIPER-R1",
  text: "For a Juniper sample therapy visit, the draft must identify the rendering provider recorded on the encounter.",
};

export const draft = {
  claim_id: "DEMO-CLAIM-03",
  rendering_provider_id: "",
  member: encounter.member,
  payer: encounter.payer,
  service_date: encounter.service_date,
  service: encounter.service,
};

export const eligibilityResponse = {
  id: "DEMO-ELIG-03",
  member: encounter.member,
  payer: encounter.payer,
  service_date: encounter.service_date,
  service: encounter.service,
  active: true,
  errors: [] as string[],
};
