#!/usr/bin/env bash
# Resume the paused autopilot run once (retry after external rate limit).
set -u
cd /home/z/my-project

npx tsx apps/agent/src/main.ts >> agent.log 2>&1 &
AGENT_PID=$!
sleep 14
echo "agent pid $AGENT_PID up"

RUN_ID=$(node -e "const db=require('better-sqlite3')('data/amolos.db');console.log(db.prepare(\"SELECT id FROM autopilot_runs WHERE status='AWAITING_HUMAN' ORDER BY created_at DESC LIMIT 1\").get()?.id??'')")
echo "resuming run: $RUN_ID"
[ -z "$RUN_ID" ] && { echo "nothing to resume"; kill "$AGENT_PID"; exit 0; }

node -e "
const db=require('better-sqlite3')('data/amolos.db');
const crypto=require('crypto');
db.prepare('INSERT INTO agent_tasks (id, job_type, state, idempotency_key, payload, correlation_id, next_run_at, max_attempts, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run(crypto.randomUUID(),'autopilot_start','PENDING',null,JSON.stringify({runId:'$RUN_ID',resume:true}),'demo-resume-2',new Date().toISOString(),5,new Date().toISOString(),new Date().toISOString());
db.prepare('UPDATE autopilot_runs SET status=? WHERE id=?').run('PENDING','$RUN_ID');
console.log('resume task enqueued');
"

for i in $(seq 1 100); do
  sleep 5
  STATUS=$(node -e "const db=require('better-sqlite3')('data/amolos.db');console.log(db.prepare('SELECT status FROM autopilot_runs WHERE id=?').get('$RUN_ID')?.status??'gone')" 2>/dev/null)
  if [ "$((i % 8))" -eq 0 ]; then
    node -e "
const db=require('better-sqlite3')('data/amolos.db');
const r=db.prepare('SELECT * FROM autopilot_runs WHERE id=?').get('$RUN_ID');
console.log('STATUS:',r.status);
try{for(const s of JSON.parse(r.stages)){if(s.status!=='PENDING')console.log('  '+s.key.padEnd(13)+s.status.padEnd(14)+String(s.note).slice(0,110))}}catch{}
"
  fi
  case "$STATUS" in
    COMPLETED|FAILED|AWAITING_HUMAN|CANCELLED) break ;;
  esac
done

echo "=== FINAL ==="
node -e "
const db=require('better-sqlite3')('data/amolos.db');
const r=db.prepare('SELECT * FROM autopilot_runs WHERE id=?').get('$RUN_ID');
console.log('STATUS:',r.status);
console.log('SUMMARY:',r.summary);
try{for(const s of JSON.parse(r.stages)){console.log('  '+s.key.padEnd(13)+s.status.padEnd(14)+String(s.note).slice(0,140))}}catch{}
const posts=db.prepare(\"SELECT platform_post_id,url,status FROM platform_posts WHERE status='PUBLISHED' ORDER BY created_at DESC LIMIT 3\").all();
console.log('published posts:',JSON.stringify(posts));
const subs=db.prepare(\"SELECT state,submission_mode,submission_platform FROM campaign_submissions ORDER BY created_at DESC LIMIT 2\").all();
console.log('submissions:',JSON.stringify(subs));
"
kill "$AGENT_PID" 2>/dev/null; wait "$AGENT_PID" 2>/dev/null
echo "resume demo done"
