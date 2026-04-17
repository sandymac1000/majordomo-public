import 'dotenv/config';
import { runConcierge } from './src/agents/concierge.js';

const message = process.argv[2] ||
  `Good morning Sandy. Please give me my morning briefing for today.
   You have no agent activity to report yet as this is your first run.
   Introduce yourself briefly and outline what you will be doing for me daily.`;

runConcierge(message);
