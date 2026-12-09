// k6 run -e BASE_URL=http://localhost:3000 -e API_KEY=sbp_... apps/api/load/k6.js
// A mail forwarder pushing submissions (some with a 200 KB PDF) while reviewers read the queue, open submissions and
// pull prefill values for approved ones.
import http from "k6/http";
import encoding from "k6/encoding";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "http://localhost:3000";
const AUTH = { headers: { authorization: `Bearer ${__ENV.API_KEY}`, "content-type": "application/json" } };
const PDF = encoding.b64encode("%PDF-1.4 " + "x".repeat(200_000));
const TEXT = (i) =>
  `Insured Name: Load Test ${i}\nMobile: 98765 43210\nPincode: 411038\nReg No: MH 12 AB ${String(1000 + (i % 9000))}\nMake: Maruti Suzuki\nModel: Baleno\nMfg Year: 2021\nIDV: 5.4 lakh\nNCB: 25%\nPolicy Expiry: 15/01/2027`;

export const options = {
  scenarios: {
    ingest: { executor: "constant-arrival-rate", exec: "ingest", rate: 30, timeUnit: "1s", duration: "40s", preAllocatedVUs: 40 },
    reviewers: {
      executor: "ramping-vus",
      exec: "read",
      stages: [
        { duration: "10s", target: 50 },
        { duration: "30s", target: 50 },
        { duration: "5s", target: 0 },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{scenario:ingest}": ["p(95)<500"],
    "http_req_duration{scenario:reviewers}": ["p(95)<300"],
  },
};

const post = (path, body) => http.post(`${BASE}${path}`, JSON.stringify(body), AUTH);

export function setup() {
  const id = post("/v1/submissions/email", { messageId: `<k6-setup-${Date.now()}>`, from: "rm@broker.example", text: TEXT(0) }).json("id");
  for (let i = 0; i < 60 && http.get(`${BASE}/v1/submissions/${id}`, AUTH).json("status") !== "review"; i++) sleep(1);
  post(`/v1/submissions/${id}/fields`, { fields: { variant: "Zeta" }, by: "k6" });
  post(`/v1/submissions/${id}/approve`, { by: "k6" });
  const insurerId = post("/v1/insurers", {
    name: `k6 General ${Date.now()}`,
    line: "motor",
    mapping: [
      { target: "VehicleRegNo", field: "registrationNumber", required: true },
      { target: "PrevPolicyEndDate", field: "previousPolicyExpiry", format: "dd/mm/yyyy" },
      { target: "IDV", field: "idv", format: "rupees" },
    ],
  }).json("id");
  return { id, insurerId };
}

export function ingest() {
  const i = Math.floor(Math.random() * 1e9);
  const attachments = i % 5 === 0 ? [{ filename: "rc.pdf", contentType: "application/pdf", contentBase64: PDF }] : [];
  check(
    post("/v1/submissions/email", { messageId: `<k6-${__VU}-${__ITER}-${i}>`, from: "rm@broker.example", text: TEXT(i), attachments }),
    {
      "ingest 202": (r) => r.status === 202,
    },
  );
}

export function read(data) {
  const res = http.batch([
    ["GET", `${BASE}/v1/submissions?status=review&limit=50`, null, AUTH],
    ["GET", `${BASE}/v1/submissions/${data.id}`, null, AUTH],
    ["GET", `${BASE}/v1/submissions/${data.id}/prefill/${data.insurerId}`, null, AUTH],
  ]);
  check(res[0], { "queue 200": (r) => r.status === 200 });
  check(res[2], { "prefill 200": (r) => r.status === 200 });
  sleep(0.5);
}
