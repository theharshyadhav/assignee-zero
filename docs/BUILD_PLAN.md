# Build plan: Dec 13 → Dec 22

Deadline: **Dec 22, 12:00 PM PST = Dec 23, 1:30 AM IST**. Aim to submit by **Dec 22 evening IST** and keep the last hours for fixes.
The software is already built and tested; the remaining work is deployment, hardware and the video.

| Day | Date | Goal | Done when |
|---|---|---|---|
| 1 | Sun Dec 13 | Order/buy rover parts. Run the dispatcher locally (SETUP §1). | Simulator mission visible on the dashboard. |
| 2 | Mon Dec 14 | `forge register`, tunnel, `forge deploy`, `forge install` (SETUP §2–4). | Assigning a work item to Assignee Zero completes a simulator mission and closes the ticket. |
| 3 | Tue Dec 15 | Rovo Fleet Ops, Teamwork Graph connection, MCP tools (SETUP §5–7). | All four entry points work; Rovo Search finds a mission report. |
| 4 | Wed Dec 16 | Assemble the rover, flash firmware, wheels-off test. | `curl …/drive` spins both wheels the right way. |
| 5 | Thu Dec 17 | Calibrate, run the bridge with the real rover; build the demo floor. | Real rover completes "Inspect shelf B3" and the photo lands in Jira. |
| 6 | Fri Dec 18 | Reliability: 10 missions in a row; tune speed/turn; deploy dispatcher to Render. | 8 of 10 missions hit the right shelf. |
| 7 | Sat Dec 19 | Submit the Marketplace listing (bonus); record all screen segments. | Review ticket link saved. |
| 8 | Sun Dec 20 | Record robot footage, edit the video (≤ 4:30), upload to YouTube **public**. | Video link works in a private window. |
| 9 | Mon Dec 21 | Devpost write-up (DEVPOST.md), screenshots, install link, judge instructions. Fresh-install test on a second site. | Someone else can follow the judge instructions. |
| 10 | Tue Dec 22 | Final checks, submit before evening IST. | Submitted with all 4 bonus prizes ticked. |

## If something slips

* **Hardware late or broken:** use Level 1 (phone on a toy car) or Level 0 (laptop webcam) from HARDWARE.md. The Jira
  experience is identical; be upfront about it in the video.
* **Teamwork Graph connection fails:** the app still works; mention the connector in the write-up and show the code.
* **Render cold starts:** keep the tunnel setup as backup during recording.
