import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { prisma } from '../config/database';
import { sendEmail } from './emailService';

/**
 * Admin user-management API used by the dashboard's Users / Roles /
 * Permissions / Invitations screens.
 *
 * The dashboard was written against a richer user model than the database has
 * (display name, per-user role row, invitation lifecycle). Rather than change
 * the schema for every field, this service projects the Prisma rows into the
 * shapes the UI consumes and translates mutations back into the relational
 * model. Keeping the translation here means the admin screens need no
 * knowledge of the database layout, and the public user endpoints keep their
 * existing security-hardened behaviour.
 */

const DEFAULT_PREFERENCES = {
  theme: 'light' as const,
  notifications: { email: true, inApp: true, sms: false },
  language: 'en',
};

const USER_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  phone: true,
  role: true,
  isActive: true,
  isLocked: true,
  settings: true,
  lastLogin: true,
  createdAt: true,
  updatedAt: true,
  Role: { select: { id: true, name: true, level: true } },
} as const;

type UserRow = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  role: string;
  isActive: boolean;
  isLocked: boolean;
  settings: unknown;
  lastLogin: Date | null;
  createdAt: Date;
  updatedAt: Date;
  Role: Array<{ id: string; name: string; level: number }>;
};

const ROLE_LEVEL_BY_ENUM: Record<string, number> = {
  ADMIN: 1,
  PROPERTY_MANAGER: 2,
  VENDOR: 3,
  USER: 3,
  OWNER: 3,
  TENANT: 4,
};

export function statusOf(row: { isActive: boolean; isLocked: boolean }): string {
  if (row.isLocked) return 'suspended';
  return row.isActive ? 'active' : 'inactive';
}

export function projectUser(row: UserRow) {
  const role = row.Role?.[0];
  const preferences =
    row.settings && typeof row.settings === 'object'
      ? { ...DEFAULT_PREFERENCES, ...(row.settings as Record<string, unknown>) }
      : DEFAULT_PREFERENCES;

  return {
    id: row.id,
    name: [row.firstName, row.lastName].filter(Boolean).join(' ').trim() || row.email,
    // Kept alongside the display name: existing admin tests and any older
    // consumer still read the split fields, and neither is sensitive.
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    roleId: role?.id ?? '',
    roleName: role?.name ?? row.role,
    status: statusOf(row),
    lastLogin: row.lastLogin?.toISOString(),
    phone: row.phone ?? undefined,
    preferences,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function projectRole(row: {
  id: string;
  name: string;
  description: string | null;
  level: number;
  createdAt: Date;
  updatedAt: Date;
  Permission: Array<{ name: string }>;
  _count?: { User: number };
}) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    permissions: row.Permission.map((permission) => permission.name).sort(),
    level: row.level,
    customPermissions: true,
    userCount: row._count?.User ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function projectPermission(row: {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const [resource, action] = row.name.split(':');
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? row.name,
    resource: resource ?? row.name,
    action: action ?? 'read',
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parsePagination(query: Record<string, unknown>) {
  const page = clampInt(query.page, 1, 1, 100000);
  const limit = clampInt(query.limit, 10, 1, 100);
  return { page, limit, skip: (page - 1) * limit };
}

function statusFilter(status: string) {
  switch (status) {
    case 'active':
      return { isActive: true, isLocked: false };
    case 'inactive':
      return { isActive: false, isLocked: false };
    case 'suspended':
      return { isLocked: true };
    case 'pending':
      return { isActive: false, lastLogin: null };
    default:
      return undefined;
  }
}

function roleEnumForName(name: string): 'ADMIN' | 'PROPERTY_MANAGER' | 'VENDOR' | 'TENANT' | 'USER' {
  const upper = name.toUpperCase();
  if (upper.includes('ADMIN')) return 'ADMIN';
  if (upper.includes('MANAGER')) return 'PROPERTY_MANAGER';
  if (upper.includes('VENDOR')) return 'VENDOR';
  if (upper.includes('TENANT') || upper.includes('OWNER')) return 'TENANT';
  return 'USER';
}

export async function listUsers(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query);
  const search = String(query.search ?? '').trim();
  const roleId = String(query.roleId ?? '').trim();
  const status = statusFilter(String(query.status ?? '').trim());

  const where: Record<string, unknown> = {};
  if (search) {
    where.OR = [
      { firstName: { contains: search, mode: 'insensitive' } },
      { lastName: { contains: search, mode: 'insensitive' } },
      { email: { contains: search, mode: 'insensitive' } },
    ];
  }
  if (roleId) where.Role = { some: { id: roleId } };
  if (status) Object.assign(where, status);

  const lastLoginFrom = String(query.lastLoginFrom ?? '').trim();
  const lastLoginTo = String(query.lastLoginTo ?? '').trim();
  if (lastLoginFrom || lastLoginTo) {
    where.lastLogin = {
      ...(lastLoginFrom ? { gte: new Date(lastLoginFrom) } : {}),
      ...(lastLoginTo ? { lte: new Date(lastLoginTo) } : {}),
    };
  }

  const [rows, total] = await Promise.all([
    prisma.user.findMany({
      where: where as any,
      select: USER_SELECT,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.user.count({ where: where as any }),
  ]);

  return { data: (rows as unknown as UserRow[]).map(projectUser), total };
}

export async function getUser(id: string) {
  const row = await prisma.user.findUnique({ where: { id }, select: USER_SELECT });
  return row ? projectUser(row as unknown as UserRow) : null;
}

export async function createUser(payload: Record<string, any>) {
  const email = String(payload.email ?? '').trim().toLowerCase();
  if (!email) throw Object.assign(new Error('email is required'), { statusCode: 400 });

  const name = String(payload.name ?? '').trim();
  const parts = name ? name.split(/\s+/) : [];
  const firstName = String(payload.firstName ?? parts[0] ?? '').trim();
  const lastName = String(payload.lastName ?? parts.slice(1).join(' ') ?? '').trim();
  if (!firstName) throw Object.assign(new Error('name is required'), { statusCode: 400 });

  const roleId = String(payload.roleId ?? '').trim();
  let roleRecord: { id: string; name: string } | null = null;
  if (roleId) {
    roleRecord = await prisma.role.findUnique({ where: { id: roleId }, select: { id: true, name: true } });
    if (!roleRecord) throw Object.assign(new Error('Role not found'), { statusCode: 400 });
  }

  const status = String(payload.status ?? 'active');
  const isActive = status !== 'inactive' && status !== 'suspended';
  const isLocked = status === 'suspended';

  // No password is accepted through this surface: the account gets an
  // unusable hash and must complete a password reset before it can log in.
  const password = await bcrypt.hash('unusable-' + crypto.randomUUID(), 10);

  const created = await prisma.user.create({
    data: {
      email,
      password,
      firstName,
      lastName,
      phone: payload.phone ? String(payload.phone) : null,
      role: roleEnumForName(roleRecord?.name ?? String(payload.role ?? 'USER')),
      isActive,
      isLocked,
      settings: (payload.preferences ?? DEFAULT_PREFERENCES) as any,
      ...(roleRecord ? { Role: { connect: { id: roleRecord.id } } } : {}),
    },
    select: USER_SELECT,
  });

  return projectUser(created as unknown as UserRow);
}

export async function updateUser(id: string, payload: Record<string, any>) {
  const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return null;

  const data: Record<string, any> = {};
  if (payload.email !== undefined) data.email = String(payload.email).trim().toLowerCase();
  if (payload.phone !== undefined) data.phone = payload.phone ? String(payload.phone) : null;
  if (payload.preferences !== undefined) data.settings = payload.preferences;

  if (payload.name !== undefined) {
    const parts = String(payload.name).trim().split(/\s+/);
    data.firstName = parts[0] ?? '';
    data.lastName = parts.slice(1).join(' ');
  }
  if (payload.firstName !== undefined) data.firstName = String(payload.firstName);
  if (payload.lastName !== undefined) data.lastName = String(payload.lastName);

  if (payload.roleId !== undefined) {
    if (!payload.roleId) {
      data.Role = { set: [] };
    } else {
      const role = await prisma.role.findUnique({
        where: { id: String(payload.roleId) },
        select: { id: true, name: true },
      });
      if (!role) throw Object.assign(new Error('Role not found'), { statusCode: 400 });
      data.Role = { set: [{ id: role.id }] };
      data.role = roleEnumForName(role.name);
    }
  }

  if (payload.status !== undefined) {
    const status = String(payload.status);
    data.isActive = status === 'active';
    data.isLocked = status === 'suspended';
  }

  const updated = await prisma.user.update({ where: { id }, data, select: USER_SELECT });
  return projectUser(updated as unknown as UserRow);
}

export async function deleteUser(id: string) {
  const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return false;
  await prisma.user.delete({ where: { id } });
  return true;
}

export async function bulkUsers(payload: Record<string, any>) {
  const userIds = Array.isArray(payload.userIds) ? payload.userIds.map(String) : [];
  const operation = String(payload.operation ?? '');
  if (!userIds.length) throw Object.assign(new Error('userIds is required'), { statusCode: 400 });

  let success = 0;
  let failed = 0;
  for (const id of userIds) {
    try {
      switch (operation) {
        case 'delete':
          await prisma.user.delete({ where: { id } });
          break;
        case 'activate':
          await prisma.user.update({ where: { id }, data: { isActive: true, isLocked: false } });
          break;
        case 'deactivate':
          await prisma.user.update({ where: { id }, data: { isActive: false, isLocked: false } });
          break;
        case 'suspend':
          await prisma.user.update({ where: { id }, data: { isActive: false, isLocked: true } });
          break;
        case 'change_role': {
          const role = await prisma.role.findUnique({
            where: { id: String(payload.roleId ?? '') },
            select: { id: true, name: true },
          });
          if (!role) throw new Error('Role not found');
          await prisma.user.update({
            where: { id },
            data: { Role: { set: [{ id: role.id }] }, role: roleEnumForName(role.name) },
          });
          break;
        }
        default:
          throw new Error('Unsupported operation');
      }
      success += 1;
    } catch {
      failed += 1;
    }
  }
  return { success, failed };
}

export async function listRoles(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query);
  const search = String(query.search ?? '').trim();
  const levelRaw = String(query.level ?? '').trim();
  const level = levelRaw ? Number.parseInt(levelRaw, 10) : undefined;

  const where: Record<string, unknown> = {};
  if (search) where.name = { contains: search, mode: 'insensitive' };
  if (level && Number.isFinite(level)) where.level = level;

  const [rows, total] = await Promise.all([
    prisma.role.findMany({
      where: where as any,
      include: { Permission: { select: { name: true } }, _count: { select: { User: true } } },
      orderBy: { level: 'asc' },
      skip,
      take: limit,
    }),
    prisma.role.count({ where: where as any }),
  ]);

  return { data: rows.map(projectRole), total };
}

export async function getRole(id: string) {
  const row = await prisma.role.findUnique({
    where: { id },
    include: { Permission: { select: { name: true } }, _count: { select: { User: true } } },
  });
  return row ? projectRole(row) : null;
}

async function ensurePermissions(names: string[]) {
  const unique = Array.from(new Set(names.map((name) => String(name).trim()).filter(Boolean)));
  if (!unique.length) return [];
  await prisma.permission.createMany({
    data: unique.map((name) => ({ name })),
    skipDuplicates: true,
  });
  return unique;
}

export async function createRole(payload: Record<string, any>) {
  const name = String(payload.name ?? '').trim().toUpperCase();
  if (!name) throw Object.assign(new Error('name is required'), { statusCode: 400 });
  const permissionNames = await ensurePermissions(
    Array.isArray(payload.permissions) ? payload.permissions : []
  );
  const level = Number.isFinite(Number(payload.level)) ? Number(payload.level) : 3;

  const created = await prisma.role.create({
    data: {
      name,
      description: payload.description ? String(payload.description) : null,
      level,
      Permission: { connect: permissionNames.map((permissionName) => ({ name: permissionName })) },
    },
    include: { Permission: { select: { name: true } }, _count: { select: { User: true } } },
  });
  return projectRole(created);
}

export async function updateRole(id: string, payload: Record<string, any>) {
  const existing = await prisma.role.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return null;

  const data: Record<string, any> = {};
  if (payload.name !== undefined) data.name = String(payload.name).trim().toUpperCase();
  if (payload.description !== undefined) data.description = payload.description || null;
  if (payload.level !== undefined && Number.isFinite(Number(payload.level))) {
    data.level = Number(payload.level);
  }
  if (Array.isArray(payload.permissions)) {
    const permissionNames = await ensurePermissions(payload.permissions);
    data.Permission = { set: permissionNames.map((permissionName) => ({ name: permissionName })) };
  }

  const updated = await prisma.role.update({
    where: { id },
    data,
    include: { Permission: { select: { name: true } }, _count: { select: { User: true } } },
  });
  return projectRole(updated);
}

export async function deleteRole(id: string) {
  const existing = await prisma.role.findUnique({
    where: { id },
    select: { id: true, _count: { select: { User: true } } },
  });
  if (!existing) return { deleted: false as const, reason: 'not_found' as const };
  if (existing._count.User > 0) {
    return { deleted: false as const, reason: 'in_use' as const };
  }
  await prisma.role.delete({ where: { id } });
  return { deleted: true as const };
}

export async function bulkRoles(payload: Record<string, any>) {
  const roleIds = Array.isArray(payload.roleIds) ? payload.roleIds.map(String) : [];
  const operation = String(payload.operation ?? '');
  if (!roleIds.length) throw Object.assign(new Error('roleIds is required'), { statusCode: 400 });

  let success = 0;
  let failed = 0;
  for (const id of roleIds) {
    try {
      if (operation === 'delete') {
        const result = await deleteRole(id);
        if (!result.deleted) throw new Error(result.reason);
      } else if (operation === 'update_permissions') {
        await updateRole(id, { permissions: payload.permissions ?? [] });
      } else {
        throw new Error('Unsupported operation');
      }
      success += 1;
    } catch {
      failed += 1;
    }
  }
  return { success, failed };
}

export async function listPermissions() {
  const rows = await prisma.permission.findMany({ orderBy: { name: 'asc' } });
  return rows.map(projectPermission);
}

const INVITATION_INCLUDE = {
  Role: { select: { id: true, name: true } },
  InvitedBy: { select: { firstName: true, lastName: true, email: true } },
} as const;

type InvitationRow = {
  id: string;
  email: string;
  roleId: string | null;
  status: string;
  message: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  Role: { id: string; name: string } | null;
  InvitedBy: { firstName: string; lastName: string; email: string };
};

export function projectInvitation(row: InvitationRow) {
  const expired = row.status === 'PENDING' && row.expiresAt.getTime() < Date.now();
  const invitedByName =
    [row.InvitedBy?.firstName, row.InvitedBy?.lastName].filter(Boolean).join(' ').trim() ||
    row.InvitedBy?.email ||
    'System';

  return {
    id: row.id,
    email: row.email,
    roleId: row.roleId ?? '',
    invitedBy: invitedByName,
    invitedByName,
    roleName: row.Role?.name ?? '',
    status: (expired ? 'expired' : String(row.status).toLowerCase()) as
      | 'pending'
      | 'accepted'
      | 'expired'
      | 'cancelled',
    message: row.message ?? '',
    expiresAt: row.expiresAt.toISOString(),
    acceptedAt: row.acceptedAt?.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function invitationExpiry() {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
}

async function deliverInvitation(
  email: string,
  roleName: string,
  token: string,
  message?: string | null
) {
  const base = process.env.DASHBOARD_URL || 'http://localhost:3002';
  const link = base + '/register?invite=' + token;
  const text =
    'You have been invited to PropertyFlow AI as ' +
    (roleName || 'a user') +
    '.\n\nAccept your invitation: ' +
    link +
    (message ? '\n\nMessage: ' + message : '') +
    '\n\nThis link expires in 7 days.';
  try {
    await sendEmail(email, 'You are invited to PropertyFlow AI', text);
  } catch (error) {
    // Email delivery is best-effort in local/dev environments; the invitation
    // record and token remain valid and can be re-sent.
    console.warn('[invitations] email delivery failed:', (error as Error).message);
  }
}

export async function listInvitations(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query);
  const status = String(query.status ?? '').trim().toUpperCase();
  const where: Record<string, unknown> = {};
  if (status) where.status = status;

  const [rows, total] = await Promise.all([
    prisma.userInvitation.findMany({
      where: where as any,
      include: INVITATION_INCLUDE,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.userInvitation.count({ where: where as any }),
  ]);
  return { data: (rows as unknown as InvitationRow[]).map(projectInvitation), total };
}

export async function createInvitation(payload: Record<string, any>, invitedById: string) {
  const email = String(payload.email ?? '').trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw Object.assign(new Error('A valid email is required'), { statusCode: 400 });
  }
  const roleId = String(payload.roleId ?? '').trim();
  if (!roleId) throw Object.assign(new Error('roleId is required'), { statusCode: 400 });

  const role = await prisma.role.findUnique({ where: { id: roleId }, select: { id: true, name: true } });
  if (!role) throw Object.assign(new Error('Role not found'), { statusCode: 400 });

  const existingUser = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existingUser) {
    throw Object.assign(new Error('A user with that email already exists'), { statusCode: 400 });
  }

  const pending = await prisma.userInvitation.findFirst({
    where: { email, status: 'PENDING', expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (pending) {
    throw Object.assign(new Error('An active invitation already exists for that email'), {
      statusCode: 400,
    });
  }

  const created = await prisma.userInvitation.create({
    data: {
      email,
      roleId: role.id,
      invitedById,
      message: payload.message ? String(payload.message) : null,
      token: crypto.randomBytes(32).toString('hex'),
      expiresAt: invitationExpiry(),
    },
    include: INVITATION_INCLUDE,
  });

  await deliverInvitation(email, role.name, created.token, created.message);
  return projectInvitation(created as unknown as InvitationRow);
}

export async function cancelInvitation(id: string) {
  const invitation = await prisma.userInvitation.findUnique({ where: { id } });
  if (!invitation) return false;
  if (invitation.status !== 'PENDING') return false;
  await prisma.userInvitation.update({
    where: { id },
    data: { status: 'CANCELLED' },
  });
  return true;
}

export async function resendInvitation(id: string) {
  const invitation = await prisma.userInvitation.findUnique({
    where: { id },
    include: INVITATION_INCLUDE,
  });
  if (!invitation) return null;
  if (invitation.status !== 'PENDING') {
    throw Object.assign(new Error('Only pending invitations can be re-sent'), { statusCode: 400 });
  }

  const updated = await prisma.userInvitation.update({
    where: { id },
    data: { expiresAt: invitationExpiry() },
    include: INVITATION_INCLUDE,
  });
  await deliverInvitation(
    updated.email,
    updated.Role?.name ?? '',
    updated.token,
    updated.message
  );
  return projectInvitation(updated as unknown as InvitationRow);
}

export async function findInvitationByToken(token: string) {
  const invitation = await prisma.userInvitation.findUnique({
    where: { token },
    include: INVITATION_INCLUDE,
  });
  return invitation ? projectInvitation(invitation as unknown as InvitationRow) : null;
}

export async function acceptInvitation(payload: Record<string, any>) {
  const token = String(payload.token ?? '').trim();
  const password = String(payload.password ?? '');
  if (!token) throw Object.assign(new Error('token is required'), { statusCode: 400 });
  if (password.length < 8) {
    throw Object.assign(new Error('Password must be at least 8 characters'), { statusCode: 400 });
  }

  const invitation = await prisma.userInvitation.findUnique({
    where: { token },
    include: INVITATION_INCLUDE,
  });
  if (!invitation) throw Object.assign(new Error('Invitation not found'), { statusCode: 404 });
  if (invitation.status !== 'PENDING') {
    throw Object.assign(new Error('Invitation is no longer valid'), { statusCode: 400 });
  }
  if (invitation.expiresAt.getTime() < Date.now()) {
    await prisma.userInvitation.update({ where: { id: invitation.id }, data: { status: 'EXPIRED' } });
    throw Object.assign(new Error('Invitation has expired'), { statusCode: 400 });
  }

  const existingUser = await prisma.user.findUnique({ where: { email: invitation.email } });
  if (existingUser) {
    throw Object.assign(new Error('A user with that email already exists'), { statusCode: 409 });
  }

  const name = String(payload.name ?? '').trim();
  const parts = name ? name.split(/\s+/) : [];
  const firstName = String(payload.firstName ?? parts[0] ?? invitation.email.split('@')[0]).trim();
  const lastName = String(payload.lastName ?? parts.slice(1).join(' ')).trim();
  const hashedPassword = await bcrypt.hash(password, 10);

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email: invitation.email,
        password: hashedPassword,
        firstName,
        lastName,
        role: roleEnumForName(invitation.Role?.name ?? 'USER'),
        isActive: true,
        ...(invitation.Role ? { Role: { connect: { id: invitation.Role.id } } } : {}),
      },
      select: { id: true, email: true, firstName: true, lastName: true },
    });
    await tx.userInvitation.update({
      where: { id: invitation.id },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    return created;
  });

  return user;
}
