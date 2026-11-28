export interface Env {
  DB: D1Database;
  ROOMS: DurableObjectNamespace;
  INBOX?: DurableObjectNamespace;
  FILES?: R2Bucket;
  JWT_SECRET: string;
  ALLOWED_ORIGINS: string;
  FILES_CLOUD_ENABLED: string;
}

export interface AuthUser {
  id: string;
  username: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser } };
