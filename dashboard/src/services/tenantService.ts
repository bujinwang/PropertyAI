import Tenant from '../models/Tenant';

const tenantService = {
  async getTenant(tenantId: string) {
    return await Tenant.findByPk(tenantId);
  },

  async updateTenant(tenantId: string, updates: Record<string, any>) {
    const tenant = await Tenant.findByPk(tenantId);
    if (!tenant) throw new Error('Tenant not found');
    return await tenant.update(updates);
  },

  async createTenant(tenantData: Record<string, any>) {
    return await Tenant.create(tenantData);
  },
};

export default tenantService;
