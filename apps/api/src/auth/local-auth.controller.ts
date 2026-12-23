import { Body, Controller, Get, HttpCode, Inject, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { LocalAuthService } from "./local-auth.service";

@Controller("auth")
export class LocalAuthController {
  constructor(@Inject(LocalAuthService) private readonly auth: LocalAuthService) {}

  @Get("status")
  status() {
    return this.auth.status();
  }

  @Post("setup")
  @HttpCode(200)
  setup(@Req() request: Request, @Body() body: unknown) {
    return this.auth.setup(body, clientKey(request));
  }

  @Post("login")
  @HttpCode(200)
  login(@Req() request: Request, @Body() body: unknown) {
    return this.auth.login(body, clientKey(request));
  }
}

function clientKey(request: Request): string {
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.split(",")[0]!.trim();
  return request.ip || request.socket.remoteAddress || "unknown";
}
