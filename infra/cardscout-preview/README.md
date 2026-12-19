# Card Scout preview Worker (`cardscout-preview`)

A throwaway Worker for trying a Card Scout branch on a phone before it goes live. It is **not** the live site, is not
built by Workers Builds, and has **no database binding**: binders made there stay in that browser, and it can never
read or change the family's binders (`cardscout_players`).

- Address: `cardscout-preview.<account workers.dev subdomain>.workers.dev/cards/` (Workers & Pages, cardscout-preview).
- Bindings: `AI` (Workers AI) only.
- Pages and scripts come from GitHub's raw file host for the branch in `BRANCH` (`worker.js`), so a push to that branch
  shows up within a minute or two. No redeploy is needed for page changes.
- `/api/cards/read` and `/api/cards/lookup` run a copy of that branch's `worker/cards-api.js`, trimmed to those two routes,
  with a stand-in database that only counts reads in memory. A change to `handleRead` needs a redeploy (below).
- Extra test switches (preview only, never on the live site): header `x-read-model` picks another model from the list in
  `worker.js`, header `x-read-prompt` (URL-encoded) tries another prompt. At most 300 reads per running copy, on top of
  the branch's 150 a day.

**Deploy / update:** upload `worker.js` here plus the trimmed `cards-api.js` as an ES module Worker named
`cardscout-preview` with one binding `{ "type": "ai", "name": "AI" }` and compatibility date 2026-11-01 (Cloudflare API
`PUT /accounts/{id}/workers/scripts/cardscout-preview`, multipart), then enable its workers.dev route
(`POST .../scripts/cardscout-preview/subdomain` with `{ "enabled": true }`). Every read costs real Workers AI neurons
from the account's shared free allowance (see below).

**Remove:** Workers & Pages, cardscout-preview, Settings, Delete. Nothing else uses it.

## Test results (2026-12-19)

78 test pictures of 39 cards: 18 Pokémon, 8 Trainer, 8 Energy, 5 of the 30th Celebration Pikachus (030/128 with a gold
08/30). Each card twice: a clear photo and a hard one (tilted more, dim, glare, blurred). **The pictures were made from
the official card scans** (tilted onto a table background, uneven light, glare, blur, noise, JPEG), not taken with a
phone camera; real photos still need a check. "Right card first" means the right card was first in the list of matches
(the page opens that card straight away when it is sure). Neither reader ever opened a wrong card.

| | Old reader (on the device) | New reader (Gemma 4 on Workers AI) |
|---|---|---|
| Clear photos, right card first | 25 of 39 | 38 of 39 (all 39 in the top 5) |
| Hard photos, right card first | 9 of 39 | 30 of 39 (34 in the top 5) |
| 30th Celebration Pikachus | 6 of 10 | 10 of 10 |
| Energy cards | 4 of 16 | 14 of 16 |
| Time per card (median, then 9 in 10 under) | 1.6 s, 2.4 s (+0.7 s once to load) | 1.8 s, 2.7 s; a few model replies took 12-16 s (the page gives up at 12 s and uses the old reader) |
| Cost | free | about 5.5 neurons a card |

The new reader's results replay the model's recorded answers through the page's real lookup, because the day's free
allowance ran out during testing; the final prompt wording was not re-run on all 78.

Models tried (camera picture = card + enlarged bottom strip; name, number and set size all right):
Gemma 4 26B 65/78 at 5.4 neurons; Llama 4 Scout 9/14 hard at 44 neurons (4/14 with a plain picture at 26); Qwen 3.8 27B
10/14 hard at 51 neurons, one 28 s reply; Mistral Small 3.1 5/14 hard at 35 neurons; Moondream 3.1 gave no answers.
The set code the models report is often made up, so the page only trusts it when the card's name agrees.

**Daily cost:** Workers AI's free plan gives the account 10,000 neurons a day (reset 00:00 UTC); past that, calls fail
(error 4006) until the reset, and nothing is billed. The typing game's voice (`paws-voice`, Deepgram Aura 2) already uses
about 8,000-9,300 a day, which leaves room for roughly 120-300 card reads. The cap of 150 reads (about 830 neurons) keeps
both inside the allowance on a normal day. On Workers Paid ($5 a month, not turned on) 400 reads a day (about 2,200
neurons) plus the voice would go 200-1,500 neurons over the included 10,000, under 2 cents a day at $0.011 per 1,000.
