import { keepAwake } from "../server/index.js";

// Called by the schedule in vercel.json. A free Supabase project pauses after a week without use.
export const GET = keepAwake;
