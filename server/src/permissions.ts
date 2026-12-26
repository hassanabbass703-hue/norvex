export const PERMISSIONS = [
  'admin.users', 'admin.company', 'audit.read',
  'masterdata.read', 'masterdata.write',
  'sales.read', 'sales.write', 'sales.approve',
  'purchasing.read', 'purchasing.write', 'purchasing.approve',
  'inventory.read', 'inventory.write', 'inventory.approve',
  'accounting.read', 'accounting.write', 'accounting.approve',
  'expenses.write', 'expenses.approve',
  'reports.read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const reads: Permission[] = ['masterdata.read', 'sales.read', 'purchasing.read', 'inventory.read', 'reports.read'];
export const DEFAULT_ROLES: Record<string, Permission[]> = {
  Owner: [...PERMISSIONS],
  Accountant: [...reads, 'accounting.read', 'accounting.write', 'accounting.approve', 'expenses.write', 'expenses.approve', 'audit.read'],
  'Sales Representative': ['masterdata.read', 'masterdata.write', 'sales.read', 'sales.write', 'inventory.read'],
  'Purchasing Officer': ['masterdata.read', 'masterdata.write', 'purchasing.read', 'purchasing.write', 'inventory.read'],
  'Warehouse Operator': ['masterdata.read', 'sales.read', 'purchasing.read', 'inventory.read', 'inventory.write'],
  Viewer: [...reads, 'accounting.read'],
};
