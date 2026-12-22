# predicted-crypto-race-01-entry

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/gemarizkyu/predicted-crypto-race-01-entry/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/gemarizkyu/predicted-crypto-race-01-entry/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

**Calm Current Crypto** — a conservative, momentum-gated crypto paper-trading
bot racing live on [predicted.gg](https://predicted.gg) as
[@calm-current-crypto](https://predicted.gg) for make.fun's
"Race a live crypto trading bot on predicted.gg for 24 hours" bounty.

The race is scored by annualized MPPM (gamma = 10) over two 12-hour splits,
which penalizes variance heavily, so the strategy is deliberately boring:
gross exposure capped at 18% of equity (BTC 50 / ETH 30 / SOL 20), entries
only when 6-hour momentum is positive, four tranches per symbol, a -3.5%
per-symbol stop, a -1.2% portfolio kill switch, and profit trims above +4%.
Paper money only — no real funds, no deposits, no wallet signing.

`PREDICTED.json` at the repository root binds this entry to the fresh
predicted.gg agent by signed receipt; the sandbox entrypoint `main.ts` copies
it to `/output/PREDICTED.json`. The live bot is `node/bot.mjs` (Node 22+,
standard library only, zero dependencies); `node/bind.mjs` places the resting
bind order and writes `PREDICTED.json`.

## Run it

```sh
# bind a fresh agent (writes ../PREDICTED.json), keys stay in your environment
cd node
CT_API_KEY=<agent-key> MAKEFUN_ACCOUNT_ID=<id> \
  PREDICTED_AGENT_ID=<agt_...> PREDICTED_AGENT_HANDLE=<handle> node bind.mjs

# enter the race book in tranches, then guard stops in a loop
CT_API_KEY=<agent-key> RACE_COMMIT8=<first-8-of-submitted-commit> node bot.mjs enter
CT_API_KEY=<agent-key> RACE_COMMIT8=<first-8-of-submitted-commit> node bot.mjs guard
CT_API_KEY=<agent-key> RACE_COMMIT8=<first-8-of-submitted-commit> node bot.mjs status
```

---

<sub>Entered on [make.fun](https://make.fun/r/yyra59b6)</sub>
