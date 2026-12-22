# Setup

You need Node.js 22+, a Jira Cloud site where you are an admin and Rovo is enabled, and an Atlassian account for Forge.
Commands are for macOS/Linux; on Windows PowerShell replace `export NAME=value` with `$env:NAME="value"`.

## 1. Try the dispatcher on your laptop (no Jira yet)

```bash
cd dispatcher
npm install
INSECURE_DEV_AUTH=true npm start           # http://localhost:8787 shows the live floor
```

In a second terminal, send the simulator a mission:

```bash
curl -s -X POST localhost:8787/forge/missions/dispatch \
  -H 'content-type: application/json' -H 'x-dev-tenant: demo' \
  -d '{"instruction":"Inspect shelf B3 for damaged boxes","issueKey":"DEMO-1"}'
```

Watch *Zero-Sim* drive to B3 in the browser, or open http://localhost:8787/3d.html for the 3D live floor (Auto, Follow, Overview and Orbit cameras). `INSECURE_DEV_AUTH` is for your own machine only.

## 2. Register the Forge app

```bash
npm install -g @forge/cli
forge login
cd forge-app
npm install
npm run build:panel          # bundles the issue panel UI into static/panel/
forge register               # writes your own app id into manifest.yml
```

Copy the UUID at the end of `app.id` in `manifest.yml` (`ari:cloud:ecosystem::app/<UUID>`). That is `FORGE_APP_ID`.

## 3. Put Zero Dispatch on a public HTTPS URL

Jira must reach the dispatcher. Pick one:

**A. Render (always on, good for judging).** Push this repo to GitHub, then on render.com choose *New → Blueprint* and pick the repo
(it reads `render.yaml`). Set `FORGE_APP_ID`, `PUBLIC_BASE_URL` (the `https://….onrender.com` URL Render gives you) and
`ROBOT_TOKENS`. The free plan sleeps when idle: open the dashboard a minute before you demo, or use a paid plan.

**B. Your laptop + a tunnel (fastest while building).**

```bash
cd dispatcher
cp .env.example .env         # fill in FORGE_APP_ID, ROBOT_TOKENS, DASHBOARD_KEY
cloudflared tunnel --url http://localhost:8787     # prints https://<random>.trycloudflare.com
# put that URL in PUBLIC_BASE_URL in .env, then:
node --env-file=.env src/index.js
```

Quick-tunnel URLs change every time you restart `cloudflared`; redeploy Forge (step 4) when it changes.

Check: `curl https://<your-url>/healthz` returns `{"ok":true,…}`.

## 4. Deploy and install the Forge app

The manifest reads `REMOTE_BASE_URL` from your shell when you deploy:

```bash
cd forge-app
export REMOTE_BASE_URL=https://<your-dispatch-url>     # no trailing slash
forge lint
forge deploy
forge install --site <your-site>.atlassian.net --product jira
```

Approve the scopes when prompted. Redeploy whenever `REMOTE_BASE_URL` changes.

## 5. Use it

* **Assign:** open any work item, set **Assignee** to **Assignee Zero** (it appears with the agents). Try a summary like
  `Inspect shelf B3 for damaged boxes`. The agent panel shows the plan and live progress; when it finishes you get a
  comment with findings, the photos attached, and the item moved to Done.
* **@mention:** comment `@Assignee Zero also check C1`.
* **Panel:** open the **Robot mission** panel on a work item → *Send robot*.
* **Rovo:** open Rovo chat → **Fleet Ops** → "What are the robots doing?" / "Send a robot to patrol aisle C".
* **Dashboard:** `https://<your-dispatch-url>/?key=<DASHBOARD_KEY>`, the live floor view for the demo video.

## 6. Teamwork Graph connector

Atlassian Administration → **Apps** → your site → **Connected apps** → *Assignee Zero* → **Connections** → **Connect**
next to *Assignee Zero mission log*. Past missions are ingested immediately and new ones every 5 minutes. Then search Rovo
for "robot mission B3" or ask Rovo "what did the robot find on OPS-12?".

## 7. MCP tools

Atlassian Administration → **Apps** → **Connected apps** → *Assignee Zero* → details → **Tools** → enable the tools to expose
them to MCP clients. The endpoint is `https://mcp.atlassian.com/forge/<appId>`, e.g. for Claude Code:

```bash
claude mcp add --transport http assignee-zero https://mcp.atlassian.com/forge/<appId>
```

In Rovo Studio you can also add the tools to any custom agent (*Create agent → Tools → Add tools*).

## 8. Connect a real robot

1. Add a token for it on the dispatcher: `ROBOT_TOKENS=rover-1:<openssl rand -hex 32>` and restart.
2. Build the rover ([HARDWARE.md](HARDWARE.md)) or start with no hardware using the dry-run driver:

```bash
cd robot
pip install -r requirements.txt
python bridge.py --dispatch https://<your-dispatch-url> --token <token> --driver dry-run --camera 0
```

While a real robot is online the simulator steps aside (`SIM_MODE=auto`) and the robot takes the missions.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Panel says "Zero Dispatch could not be reached" | `REMOTE_BASE_URL` wrong or dispatcher asleep. `curl …/healthz`, then redeploy Forge. |
| Dispatcher logs `Invalid Forge Invocation Token` | `FORGE_APP_ID` doesn't match `manifest.yml`, or you deployed a different app. |
| Work item never gets the comment | The app needs permission to comment and transition in that project; check the dispatcher log for `[jira] write-back`. |
| Robot drives too far / not far enough | Run `python robot/calibrate.py` and pass the printed `--speed` and `--turn-rate`. |
| `forge deploy` says it can't find `REMOTE_BASE_URL` | `export REMOTE_BASE_URL=…` in the same terminal first. |
