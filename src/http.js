export function getErrorStatus(error) {
  if (!error || typeof error !== "object") return undefined;
  const s = error.status ?? error.statusCode;
  return typeof s === "number" ? s : undefined;
}

export function formatError(error) {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "unknown error";
}

export function isRetriableError(error) {
  const status = getErrorStatus(error);
  if (status === undefined) return true;
  return status === 408 || status === 429 || status >= 500;
}

export function shouldRetryStatus(statusCode) {
  return statusCode === 408 || statusCode === 429 || statusCode >= 500;
}