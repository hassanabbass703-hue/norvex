import { api, can, company } from '../core/api.js';
import { button, dataList, formModal, h, page, table } from '../core/ui.js';

export async function users() {
  const { roles, permissions } = await api('/admin/roles');
  const create = async () => formModal('New user', [{ name: 'name', label: 'Name' }, { name: 'email', label: 'Email', type: 'email' },
    { name: 'password', label: 'Temporary password (10+ characters)', type: 'password' },
    { name: 'role', label: 'Role', type: 'select', options: roles.map((r) => ({ value: r.id, label: r.name })) }],
  (v, run) => run('/admin/users', { name: v.name, email: v.email, password: v.password, roleIds: [v.role] }));
  const role = async () => {
    const boxes = permissions.map((p) => ({ p, el: h('input', { type: 'checkbox' }) }));
    formModal('New role', [{ name: 'name', label: 'Role name', wide: true }], (v, run) => run('/admin/roles', { name: v.name, permissions: boxes.filter((b) => b.el.checked).map((b) => b.p) }),
      { extra: h('fieldset', {}, h('legend', {}, 'Permissions'), boxes.map((b) => h('label', {}, b.el, ` ${b.p}`))) });
  };
  const actions = (u) => [button(u.active ? 'Deactivate' : 'Activate', async () => { await api(`/admin/users/${u.id}`, { method: 'PUT', body: { active: !u.active } }); window.dispatchEvent(new Event('refresh')); }),
    button('Reset password', async () => formModal(`Reset password: ${u.name}`, [{ name: 'password', label: 'New password', type: 'password' }], (v, run) => run(`/admin/users/${u.id}`, v, 'PUT')))];
  return page('Users & roles', null, [button('New user', create, 'primary'), button('New role', role)],
    dataList('/admin/users', [{ key: 'name', label: 'Name', sort: true }, { key: 'email', label: 'Email', sort: true }, { key: 'roles', label: 'Roles' }, { key: 'active', label: 'Active' }], { actions, name: 'users' }),
    h('div', { class: 'card' }, h('h2', {}, 'Roles'), table([{ key: 'name', label: 'Role' }, { key: 'permissions', label: 'Permissions', render: (r) => h('div', { style: 'white-space:normal' }, r.permissions.join(', ')) }], roles)));
}
export const audit = () => page('Audit log', 'Append-only record of changes.', null,
  dataList('/admin/audit', [{ key: 'at', label: 'When', type: 'time', sort: true }, { key: 'user_name', label: 'User' }, { key: 'action', label: 'Action', sort: true }, { key: 'entity', label: 'Record', sort: true }, { key: 'entity_id', label: 'ID' }], { name: 'audit' }));

export async function settings() {
  const [branches, warehouses] = can('masterdata.read') ? [await api('/admin/branches'), await api('/warehouses')] : [[], []];
  const reload = () => location.reload();
  return page('Settings', `${company().name} · ${company().currency}`, null,
    can('admin.company') ? h('div', { class: 'card' }, h('h2', {}, 'Company'), h('p', {}, `Sales discounts above ${Number(company().discount_limit)}% need approval.`), h('div', { class: 'tools' },
      button('Change discount limit', async () => formModal('Discount limit', [{ name: 'discountLimit', label: 'Percent', type: 'number', value: company().discount_limit, min: 0 }], async (v, run) => { await run('/admin/company', v, 'PUT'); reload(); })),
      button('New company', async () => formModal('New company', [{ name: 'name', label: 'Name' }, { name: 'currency', label: 'Currency', type: 'select', options: ['USD', 'PKR', 'GBP', 'EUR', 'AED'].map((c) => ({ value: c, label: c })) }], async (v, run) => { await run('/admin/companies', v); reload(); })),
      button('New branch', async () => formModal('New branch', [{ name: 'name', label: 'Name' }], (v, run) => run('/admin/branches', v))))) : null,
    h('div', { class: 'card' }, h('h2', {}, 'Branches and warehouses'), table([{ key: 'name', label: 'Branch' }], branches), table([{ key: 'name', label: 'Warehouse' }, { key: 'branch', label: 'Branch' }], warehouses),
      can('inventory.approve') ? button('New warehouse', async () => formModal('New warehouse', [{ name: 'name', label: 'Name' }, { name: 'branchId', label: 'Branch', type: 'select', options: branches.map((b) => ({ value: b.id, label: b.name })) }], (v, run) => run('/warehouses', v))) : null),
    h('div', { class: 'card' }, h('h2', {}, 'Your password'), button('Change password', async () => formModal('Change password', [{ name: 'current', label: 'Current password', type: 'password' }, { name: 'next', label: 'New password (10+ characters)', type: 'password' }],
      async (v, run) => { await run('/auth/password', v); reload(); }))));
}
