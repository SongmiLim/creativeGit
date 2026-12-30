import { createHandlers } from "./handlers.js";
import { createStore, storeUnavailable } from "./store/handler.js";
import { supabaseImages } from "./store/images.js";
import { postgresDatabase } from "./store/postgres.js";

export const handlers = createHandlers();

const { DATABASE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, OWNER_KEY } = process.env;
export const store =
  DATABASE_URL && SUPABASE_URL && SUPABASE_SECRET_KEY
    ? createStore({ db: postgresDatabase(DATABASE_URL), images: supabaseImages(SUPABASE_URL, SUPABASE_SECRET_KEY), ownerKey: OWNER_KEY }).handle
    : storeUnavailable;
