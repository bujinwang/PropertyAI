import { Request, Response } from 'express';
import * as adminUserService from '../services/adminUser.service';

function sendError(res: Response, error: any) {
  const status = Number(error?.statusCode) || 500;
  res.status(status).json({ error: error?.message ?? 'Internal server error' });
}

export const listUsers = async (req: Request, res: Response) => {
  try {
    res.json(await adminUserService.listUsers(req.query as Record<string, unknown>));
  } catch (error) {
    sendError(res, error);
  }
};

export const getUser = async (req: Request, res: Response) => {
  try {
    const user = await adminUserService.getUser(req.params.id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    sendError(res, error);
  }
};

export const createUser = async (req: Request, res: Response) => {
  try {
    res.status(201).json(await adminUserService.createUser(req.body));
  } catch (error) {
    sendError(res, error);
  }
};

export const updateUser = async (req: Request, res: Response) => {
  try {
    const user = await adminUserService.updateUser(req.params.id, req.body);
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    sendError(res, error);
  }
};

export const deleteUser = async (req: Request, res: Response) => {
  try {
    const deleted = await adminUserService.deleteUser(req.params.id);
    if (!deleted) return res.status(404).json({ message: 'User not found' });
    res.status(204).send();
  } catch (error) {
    sendError(res, error);
  }
};

export const bulkUsers = async (req: Request, res: Response) => {
  try {
    res.json(await adminUserService.bulkUsers(req.body));
  } catch (error) {
    sendError(res, error);
  }
};

export const listRoles = async (req: Request, res: Response) => {
  try {
    res.json(await adminUserService.listRoles(req.query as Record<string, unknown>));
  } catch (error) {
    sendError(res, error);
  }
};

export const getRole = async (req: Request, res: Response) => {
  try {
    const role = await adminUserService.getRole(req.params.id);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    res.json(role);
  } catch (error) {
    sendError(res, error);
  }
};

export const createRole = async (req: Request, res: Response) => {
  try {
    res.status(201).json(await adminUserService.createRole(req.body));
  } catch (error) {
    sendError(res, error);
  }
};

export const updateRole = async (req: Request, res: Response) => {
  try {
    const role = await adminUserService.updateRole(req.params.id, req.body);
    if (!role) return res.status(404).json({ message: 'Role not found' });
    res.json(role);
  } catch (error) {
    sendError(res, error);
  }
};

export const deleteRole = async (req: Request, res: Response) => {
  try {
    const result = await adminUserService.deleteRole(req.params.id);
    if (!result.deleted && result.reason === 'not_found') {
      return res.status(404).json({ message: 'Role not found' });
    }
    if (!result.deleted && result.reason === 'in_use') {
      return res.status(400).json({ error: 'Role is assigned to users and cannot be deleted' });
    }
    res.status(204).send();
  } catch (error) {
    sendError(res, error);
  }
};

export const bulkRoles = async (req: Request, res: Response) => {
  try {
    res.json(await adminUserService.bulkRoles(req.body));
  } catch (error) {
    sendError(res, error);
  }
};

export const listPermissions = async (_req: Request, res: Response) => {
  try {
    res.json(await adminUserService.listPermissions());
  } catch (error) {
    sendError(res, error);
  }
};

export const listInvitations = async (req: Request, res: Response) => {
  try {
    res.json(await adminUserService.listInvitations(req.query as Record<string, unknown>));
  } catch (error) {
    sendError(res, error);
  }
};

export const createInvitation = async (req: Request, res: Response) => {
  try {
    const invitedById = (req as any).user?.id;
    if (!invitedById) return res.status(401).json({ message: 'Authentication required' });
    res.status(201).json(await adminUserService.createInvitation(req.body, invitedById));
  } catch (error) {
    sendError(res, error);
  }
};

export const cancelInvitation = async (req: Request, res: Response) => {
  try {
    const cancelled = await adminUserService.cancelInvitation(req.params.id);
    if (!cancelled) return res.status(404).json({ message: 'Pending invitation not found' });
    res.status(204).send();
  } catch (error) {
    sendError(res, error);
  }
};

export const resendInvitation = async (req: Request, res: Response) => {
  try {
    const invitation = await adminUserService.resendInvitation(req.params.id);
    if (!invitation) return res.status(404).json({ message: 'Invitation not found' });
    res.json(invitation);
  } catch (error) {
    sendError(res, error);
  }
};

export const getInvitationByToken = async (req: Request, res: Response) => {
  try {
    const invitation = await adminUserService.findInvitationByToken(req.params.token);
    if (!invitation) return res.status(404).json({ message: 'Invitation not found' });
    res.json({
      email: invitation.email,
      roleName: invitation.roleName,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      invitedByName: invitation.invitedByName,
    });
  } catch (error) {
    sendError(res, error);
  }
};

export const acceptInvitation = async (req: Request, res: Response) => {
  try {
    res.status(201).json(await adminUserService.acceptInvitation(req.body));
  } catch (error) {
    sendError(res, error);
  }
};
