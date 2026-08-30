import { openDatabase, createRepos } from "@amolos/db";

const handle = openDatabase("/home/z/my-project/data/amolos.db");
const repos = createRepos(handle);
const campaignId = "632bcc20-cbd1-4688-966e-5315386d8a01";

const tasks = repos.campaignTasks.listByCampaign(campaignId);
console.log("=== campaign_tasks ===");
for (const t of tasks) {
  console.log(`taskType=${t.taskType} confidence=${t.confidence}% status=${t.status} humanAction=${t.humanActionRequired}`);
  console.log(`  capabilities=${t.requiredCapabilities}`);
  console.log(`  reasoning=${t.reasoning.slice(0, 160)}`);
}

const plans = repos.toolchainPlans.listRecent(10).filter((p) => p.campaignId === campaignId);
console.log("\n=== toolchain_plans ===");
for (const p of plans) {
  console.log(`status=${p.status} cost=${p.estimatedCostClass} confidence=${p.confidence}%`);
  const selections = JSON.parse(p.selections) as Array<{ capabilityGroup: string; tools: Array<{ tool: { id: string } }>; status: string }>;
  for (const s of selections) {
    console.log(`  [${s.status}] ${s.capabilityGroup}: ${s.tools.map((t) => t.tool.id).join(" + ")}`);
  }
  console.log(`  unsatisfied=${p.unsatisfiedCapabilities}`);
}

const monetization = repos.monetization.listByCampaign(campaignId);
console.log("\n=== monetization_assessments ===");
for (const m of monetization) {
  console.log(`EV/hour=$${(m.expectedValuePerHourCents / 100).toFixed(2)} approvalP=${(m.approvalProbability / 100).toFixed(2)} objective=${m.dominantObjective} risk=${m.risk}`);
  console.log(`  unknowns=${m.unknowns}`);
}

const checkpoints = repos.humanCheckpoints.listByCampaign(campaignId);
console.log("\n=== human_checkpoints ===");
for (const c of checkpoints) {
  console.log(`[${c.resolvedAt ? "RESOLVED" : "OPEN"}] ${c.checkpoint} reason=${c.reason}`);
  console.log(`  question=${c.question.slice(0, 200)}`);
}

const recent = repos.tasks.listRecent(15);
console.log("\n=== recent agent jobs ===");
for (const t of recent.slice(0, 12)) {
  console.log(`${t.state.padEnd(10)} ${t.jobType.padEnd(26)} ${t.error ? "ERR" : ""}`);
}
handle.close();
