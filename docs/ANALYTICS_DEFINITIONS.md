# WorkSphere analytics definitions

These definitions are implemented by the FastAPI analytics service and consumed through the Express API. The browser never calls FastAPI directly.

## Scope

- Input is a snapshot of **parent tasks only** (`parentId = null`) for the authorized organization.
- `now` is supplied by Express at request time.
- Delivery ranges are limited to 1–90 days.

## Definitions

| Metric                | Definition                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open tasks            | Tasks whose status is not `DONE`.                                                                                                                                         |
| Overdue tasks         | Open tasks with a due date earlier than `now`. Tasks without due dates are excluded.                                                                                      |
| Overdue rate          | Overdue open tasks ÷ open tasks × 100. Zero when there are no open tasks.                                                                                                 |
| Completion rate       | Completed tasks ÷ total tasks × 100. Zero when there are no tasks.                                                                                                        |
| Priority weight       | `URGENT=4`, `HIGH=3`, `NORMAL=2`, `LOW=1`; unknown values use weight 2.                                                                                                   |
| Workload              | Open tasks grouped by assignee. Unassigned work is reported as its own group. Weighted load sums priority weights.                                                        |
| Cycle time            | Completed timestamp minus created timestamp, in days. Mean and median exclude incomplete tasks and negative durations.                                                    |
| Delivery trend        | Completed tasks grouped by completion calendar date over the selected UTC range.                                                                                          |
| Project progress      | Completed parent tasks ÷ total parent tasks × 100, rounded.                                                                                                               |
| Project health score  | `progress × 0.7 + on-time ratio × 30`, where the on-time ratio is `1 − overdue open tasks ÷ open tasks` (or 1 when there are no open tasks). Rounded to an integer 0–100. |
| Project health status | `Healthy` at 80+, `At risk` at 60+, otherwise `Critical`; `No data` when a project has no tasks.                                                                          |

## Activity processing

`POST /process/task-activity` accepts either a JSON list, a JSON object with `records`, or newline-delimited JSON. Each record requires a task identifier, action, and valid ISO-8601 `createdAt`. Malformed records are skipped and reported (first 20 errors) with overall processed/skipped counts. Aggregates include actions, statuses, completions, and average cycle days when completion timestamps are present.

## Service authentication

Express sends `X-Analytics-Service-Secret` from `ANALYTICS_SERVICE_SECRET`. The FastAPI service compares it on every protected request. For local unauthenticated development only, set `ANALYTICS_ALLOW_UNAUTHENTICATED=1`; never use that mode in a deployed environment.
