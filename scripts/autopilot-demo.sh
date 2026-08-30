#!/usr/bin/env bash
# Live autopilot demo: start the agent, trigger the run, watch it progress.
# The sandbox reaps background processes between tool calls, so the whole
# demo (agent lifetime included) happens inside this one script.
set -u
cd /home/z/my-project

echo "=== starting agent ==="
npx tsx apps/agent/src/main.ts >> agent.log 2>&1 &
AGENT_PID=$!
sleep 14
if ! kill -0 "$AGENT_PID" 2>/dev/null; then
  echo "AGENT FAILED TO START"; tail -20 agent.log; exit 1
fi
echo "agent pid $AGENT_PID up"

# The run row was already created (PENDING) by the dashboard API earlier.
RUN_ID=$(node -e "const db=require('better-sqlite3')('data/amolos.db');const r=db.prepare('SELECT id FROM autopilot_runs ORDER BY created_at DESC LIMIT 1').get();console.log(r?r.id:'')")
echo "run: $RUN_ID"

if [ -z "$RUN_ID" ]; then
  echo "no run found"; kill "$AGENT_PID" 2>/dev/null; exit 1
fi

# If the previous run was stranded RUNNING by an agent death, resume it.
node -e "
const db=require('better-sqlite3')('data/amolos.db');
const r=db.prepare('SELECT id,status FROM autopilot_runs ORDER BY created_at DESC LIMIT 1').get();
if (r && r.status==='RUNNING') { db.prepare('UPDATE autopilot_runs SET status=?, error=? WHERE id=?').run('FAILED','agent died mid-run (sandbox)', r.id); console.log('reset stranded run to FAILED'); }
"

# Cancel the old paused run so the fresh SELECT can pick the best candidate.
node -e "
const db=require('better-sqlite3')('data/amolos.db');
db.prepare(\"UPDATE autopilot_runs SET status='CANCELLED', finished_at=? WHERE status IN ('AWAITING_HUMAN','FAILED')\").run(new Date().toISOString());
console.log('old paused runs cancelled');
"

# Create the FRESH run row (SELECT will pick the best CANDIDATE).
node -e "
const db=require('better-sqlite3')('data/amolos.db');
const crypto=require('crypto');
const id=crypto.randomUUID();
db.prepare('INSERT INTO autopilot_runs (id,status,trigger,correlation_id,campaign_id,current_stage,stages,context,summary,error,task_id,started_at,finished_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
  .run(id,'PENDING','operator:demo','demo-'+id.slice(0,8),null,null,'[]','{}',null,null,null,null,null,new Date().toISOString(),new Date().toISOString());
console.log('fresh run:',id);
"
RUN_ID=$(node -e "const db=require('better-sqlite3')('data/amolos.db');console.log(db.prepare('SELECT id FROM autopilot_runs ORDER BY created_at DESC LIMIT 1').get().id)")
echo "fresh run: $RUN_ID"

# Enqueue the autopilot_start task for the fresh run.
node -e "
const db=require('better-sqlite3')('data/amolos.db');
const crypto=require('crypto');
const id=crypto.randomUUID();
db.prepare('INSERT INTO agent_tasks (id, job_type, state, idempotency_key, payload, correlation_id, next_run_at, max_attempts, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run(id,'autopilot_start','PENDING',null,JSON.stringify({runId:'$RUN_ID',resume:false}),'demo-resume',new Date().toISOString(),5,new Date().toISOString(),new Date().toISOString());
console.log('autopilot_start task enqueued');
"

poll() {
  node -e "
const db=require('better-sqlite3')('data/amolos.db');
const r=db.prepare('SELECT * FROM autopilot_runs WHERE id=?').get('$RUN_ID');
if(!r){console.log('no run');process.exit(0)}
console.log('STATUS:',r.status,'| stage:',r.currentStage||'-');
try{for(const s of JSON.parse(r.stages)){if(s.status!=='PENDING')console.log('  '+s.key.padEnd(13)+s.status.padEnd(14)+String(s.note).slice(0,120))}}catch{}
"
}

echo "=== polling run (up to 8 min) ==="
for i in $(seq 1 96); do
  sleep 5
  STATUS=$(node -e "const db=require('better-sqlite3')('data/amolos.db');console.log(db.prepare('SELECT status FROM autopilot_runs WHERE id=?').get('$RUN_ID')?.status??'gone')" 2>/dev/null)
  if [ "$((i % 6))" -eq 0 ]; then poll; fi
  case "$STATUS" in
    COMPLETED|FAILED|AWAITING_HUMAN|CANCELLED) break ;;
  esac
done

echo "=== FINAL STATE ==="
poll
node -e "
const db=require('better-sqlite3')('data/amolos.db');
const r=db.prepare('SELECT * FROM autopilot_runs WHERE id=?').get('$RUN_ID');
console.log('SUMMARY:',r.summary);
console.log('lessons:',db.prepare('SELECT COUNT(*) c FROM autopilot_lessons').get().c);
const c=db.prepare(\"SELECT name,status FROM campaigns WHERE id=(SELECT campaign_id FROM autopilot_runs WHERE id=?)\").get('$RUN_ID');
if(c)console.log('campaign:',c.name,'->',c.status);
"

echo "=== stopping agent ==="
kill "$AGENT_PID" 2>/dev/null
wait "$AGENT_PID" 2>/dev/null
echo "demo done"
