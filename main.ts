import { runBot } from './vendor/agentfun-bot.ts';
import { makeBot } from './strategy.ts';

await runBot(makeBot());
