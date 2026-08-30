import { openDatabase, createRepos } from "@amolos/db";
const h = openDatabase("/home/z/my-project/data/amolos.db");
const r = createRepos(h);
const campaignId = "bf42e7aa-d517-4666-ac00-9679b92aeb81";

console.log("=== campaign ===");
const c = r.campaigns.getById(campaignId)!;
console.log(`status=${c.status}`);

console.log("\n=== recent jobs (full chain) ===");
for (const t of r.tasks.listRecent(10)) console.log(`${t.state.padEnd(10)} ${t.jobType}`);

console.log("\n=== task intelligence ===");
for (const t of r.campaignTasks.listByCampaign(campaignId)) console.log(`type=${t.taskType} status=${t.status}`);

console.log("\n=== submission (honest gate) ===");
const subs = r.submissions.listByCampaign(campaignId);
for (const s of subs) console.log(`state=${s.state} mode=${s.submissionMode} platform=${s.submissionPlatform}`);

console.log("\n=== checkpoints ===");
for (const cp of r.humanCheckpoints.listByCampaign(campaignId)) console.log(`[${cp.resolvedAt ? "RESOLVED" : "OPEN"}] ${cp.checkpoint}: ${cp.question.slice(0, 110)}`);

console.log("\n=== notifications ===");
for (const n of r.notifications.listRecent(8)) console.log(`[${n.severity}] ${n.kind}: ${n.title}`);

console.log("\n=== monetization (EV/hour) ===");
for (const m of r.monetization.listByCampaign(campaignId)) console.log(`EV/h=${m.expectedValuePerHourCents}c approvalP=${m.approvalProbability}%`);
h.close();
