#!/usr/bin/env node
// Break the demo services in realistic ways, then watch PagerPilot work it out.
//   node demo/chaos.mjs bad-deploy | saturation | memory-leak | bad-flag | reset
const urls = {
  checkout: process.env.CHECKOUT_URL ?? "http://127.0.0.1:5001",
  payments: process.env.PAYMENTS_URL ?? "http://127.0.0.1:5002",
  inventory: process.env.INVENTORY_URL ?? "http://127.0.0.1:5003",
};

const post = (svc, path, body = {}) =>
  fetch(`${urls[svc]}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

const scenarios = {
  "bad-deploy": {
    about: "payments ships 2.3.1 with a null-pointer bug in charge(). About a third of requests fail. A restart will not help; a rollback will.",
    run: () => post("payments", "/admin/deploy", { version: "2.3.1", buggy: true, commit: "9f8e7d6" }),
  },
  saturation: {
    about: "inventory's database pool saturates. Latency climbs past the SLO. More replicas spread the load.",
    run: () => post("inventory", "/admin/chaos", { saturationMs: 900 }),
  },
  "memory-leak": {
    about: "checkout leaks memory on every request until allocations fail. A restart clears it (and the postmortem should ask for a real fix).",
    run: () => post("checkout", "/admin/chaos", { leaking: true }),
  },
  "bad-flag": {
    about: "The new-pricing-engine flag is switched on in checkout, and it cannot price INR. Turning the flag off fixes it.",
    run: async () => {
      await post("checkout", "/admin/chaos", { pricingBug: true });
      return post("checkout", "/admin/flag", { flag: "new-pricing-engine", enabled: true });
    },
  },
  reset: {
    about: "Clear every fault on every service.",
    run: () => Promise.all(Object.keys(urls).map((s) => post(s, "/admin/reset"))),
  },
};

const name = process.argv[2];
const s = scenarios[name];
if (!s) {
  console.log("Usage: node demo/chaos.mjs <scenario>\n");
  for (const [k, v] of Object.entries(scenarios)) console.log(`  ${k.padEnd(12)} ${v.about}`);
  process.exit(1);
}
console.log(`${name}: ${s.about}`);
console.log(JSON.stringify(await s.run(), null, 2));
console.log("\nAlerts fire after 1-2 minutes. Open http://localhost:3300/incidents to watch the agent.");
