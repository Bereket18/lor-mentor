import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { CAPABILITY_KEY } from '../decorators/require-capability.decorator';
import { rolesForCapability, type Capability } from '../access-control';
import type { RequestUser } from '../types/request-user';

/**
 * Enforces `@RequiresCapability(...)`. Pairs with `JwtAuthGuard`, which has
 * already attached `request.user`. A route with no capability metadata is
 * allowed through (the existing `@Roles(...)` routes are untouched).
 */
@Injectable()
export class CapabilityGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const capability = this.reflector.getAllAndOverride<Capability>(
      CAPABILITY_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!capability) return true;

    const { user } = context
      .switchToHttp()
      .getRequest<Request & { user?: RequestUser }>();

    const allowed = rolesForCapability(capability);
    if (user && (allowed as readonly string[]).includes(user.role)) {
      return true;
    }

    throw new ForbiddenException(
      `Access denied. This action requires the "${capability}" capability.`,
    );
  }
}
