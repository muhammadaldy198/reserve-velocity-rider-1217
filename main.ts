// Entrypoint: run the selective reserve-velocity rider with its
// shipped defaults (velocity 3, lookback 150, take-profit 1.7,
// stop 0.4, drawdown brake 28%) against the harness stream.
import { runBot } from './vendor/agentfun-bot.ts';
import { makeBot } from './strategy.ts';

await runBot(makeBot());
