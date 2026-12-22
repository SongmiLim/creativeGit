/** A failure worth explaining. The message is shown to the user, so never put secrets in it. */
export class ServerError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}
export const configError = (message: string) => new ServerError(500, "bad_config", message);
export const badRequest = (message: string) => new ServerError(400, "bad_request", message);
/** A step (planner, generator, evaluator) could not finish. */
export const stepError = (message: string, code = "step_failed") => new ServerError(502, code, message);
