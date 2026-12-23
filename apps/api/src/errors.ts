import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { Response } from "express";
import { log } from "@aidversary/shared";

export class ApiError extends HttpException {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details: Record<string, unknown> = {}) {
    super(message, status);
    this.code = code;
    this.details = details;
  }
}

export function zodDetails(issues: Array<{ path: Array<string | number>; message: string }>): Record<string, unknown> {
  return { issues: issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) };
}

/** Client-caused persistence errors (malformed ids, missing rows, unique clashes) must not surface as 500s. */
export function mapDatabaseError(exception: unknown): { status: number; code: string; message: string } | null {
  if (!(exception instanceof Error)) return null;
  const code = (exception as { code?: unknown }).code;
  if (exception.name === "PrismaClientKnownRequestError") {
    if (code === "P2023" || code === "P2025") return { status: 404, code: "NOT_FOUND", message: "Resource not found" };
    if (code === "P2002") return { status: 409, code: "CONFLICT_STATE", message: "Resource already exists" };
  }
  if (exception.name === "PrismaClientKnownRequestError" || exception.name === "PrismaClientValidationError") {
    if (/Error creating UUID|invalid input syntax for type uuid/i.test(exception.message)) {
      return { status: 404, code: "NOT_FOUND", message: "Resource not found" };
    }
  }
  return null;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof ApiError) {
      response.status(exception.getStatus()).json({
        error: { code: exception.code, message: exception.message, details: exception.details },
      });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN" : status === 404 ? "NOT_FOUND" : "VALIDATION";
      response.status(status).json({
        error: { code, message: exception.message, details: {} },
      });
      return;
    }
    const mapped = mapDatabaseError(exception);
    if (mapped) {
      response.status(mapped.status).json({ error: { code: mapped.code, message: mapped.message, details: {} } });
      return;
    }
    log("error", "unhandled error", {
      name: exception instanceof Error ? exception.name : "unknown",
      message: exception instanceof Error ? exception.message : "",
    });
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: { code: "INTERNAL", message: "Internal error", details: {} },
    });
  }
}
