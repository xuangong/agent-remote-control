# Favorites answers
Module: `agent-remote-lab/src/features/sessions/session-stars-client.ts` (reading and checking `/v1/favorites` and `/v1/stars`), `useSessionStars.ts` (what the page shows); the Relay side: `agent-relay-core/src/favorites.ts`, `session-stars.ts`, `state.ts`.

| Clauses | Gaps when written | Closed by a test | Not tested, with the reason |
|---:|---:|---:|---:|
| 5 | 0 | 4 | 1 |

## Guarantees
- F1. A successful answer whose body cannot be read to the end (a network drop, a page the browser suspends, the 12 s timeout) or is not JSON (a proxy page) is a load failure ("Favorites could not be loaded. Try again."), never an invalid answer. A read (`GET`) is asked again once before it fails. (Tests: `session-stars-client.test.ts` > "reads a favorites answer again once when its body is cut off", "reports a favorites body that is … twice as a load failure".)
- F2. A change (`POST`, `DELETE`) is never sent twice: when its answer is cut off it may have been applied, so the page reads the tree again and says the change could not be confirmed. A cancelled request stops without another one. (Tests: `session-stars-client.test.ts` > "never sends a favorites command twice", "stops without another request when the caller cancels"; `useSessionStars.test.tsx` > "reads the tree again after a change whose answer was cut off".)
- F3. An answer that parsed but breaks the contract is invalid and names its first broken field (`stars[3].online`, `folders[0].order`, `revision`, `successionProgress`) in the message the person sees and in the console. (Tests: `session-stars-client.test.ts` > "names the field … when a parsed favorites answer breaks the contract", "names the field of a star list answer".)

## Decisions
- F4. One entry that breaks the contract fails the whole list; the page does not drop it and show the rest. The Relay checks every star when it is saved and the whole state when it is loaded (`state.ts`, the Cloudflare store's load), so a broken entry is a contract break between Relay and page, to be seen and fixed at its source with the named field. Dropping it would hide a favorite and number the positions of the rest without it, so the next move or removal would be computed on a tree the Relay does not hold. Not tested beyond F3: it is the absence of a partial view.

## Errors and refusals
- F5. A refusal with a status (409 conflict, 404, 503) keeps the Relay's own words; a 409 reads the tree again. (Tests: `useSessionStars.test.tsx` > "refreshes a stale tree after conflict without replaying the requested move".)

| Clause | Test(s) that prove it |
|---|---|
| F1 | `session-stars-client.test.ts` > "reads a favorites answer again once when its body is cut off", "reports a favorites body that is cut off / a proxy page twice as a load failure, not as invalid" |
| F2 | `session-stars-client.test.ts` > "never sends a favorites command twice when its answer is cut off", "stops without another request when the caller cancels while the body is read"; `useSessionStars.test.tsx` > "reads the tree again after a change whose answer was cut off, without sending the change twice" |
| F3 | `session-stars-client.test.ts` > "names the field %s when a parsed favorites answer breaks the contract", "names the field of a star list answer that breaks the contract" |
| F5 | `useSessionStars.test.tsx` > "refreshes a stale tree after conflict without replaying the requested move" |
