import { api, can } from '../core/api.js';
import { button, dataList, formModal, modal, page, table } from '../core/ui.js';

export function partnerForm(kind, row) {
  const path = `/${kind}s`;
  formModal(`${row ? 'Edit' : 'New'} ${kind}`, [
    { name: 'name', label: 'Name', value: row?.name, wide: true },
    { name: 'email', label: 'Email', type: 'email', value: row?.email, required: false },
    { name: 'phone', label: 'Phone', value: row?.phone, required: false },
    { name: 'address', label: 'Address', value: row?.address, required: false, wide: true },
    { name: 'creditLimit', label: 'Credit limit (0 = no limit)', type: 'number', value: row?.credit_limit ?? 0, min: 0 },
    { name: 'paymentDays', label: 'Payment terms (days)', type: 'number', step: '1', value: row?.payment_days ?? 30, min: 0 },
    { name: 'active', label: 'Active', type: 'checkbox', value: row?.active },
  ], (v, run) => run(row ? `${path}/${row.id}` : path, v, row ? 'PUT' : 'POST'));
}
export function partners(kind) {
  const title = kind === 'customer' ? 'Customers' : 'Suppliers';
  const statement = async (row) => {
    const s = await api(`/reports/statement/${row.id}`);
    modal(`Statement: ${s.partner}`, table([{ key: 'date', label: 'Date' }, { key: 'number', label: 'Number' }, { key: 'kind', label: 'Type' },
      { key: 'amount', label: 'Amount', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }], s.rows),
    button('Close', async () => document.querySelector('dialog[open]').close()));
  };
  return page(title, null, can('masterdata.write') ? button(`New ${kind}`, async () => partnerForm(kind), 'primary') : null,
    dataList(`/${kind}s`, [{ key: 'name', label: 'Name', sort: true }, { key: 'email', label: 'Email' }, { key: 'phone', label: 'Phone' },
      { key: 'balance', label: 'Outstanding', type: 'money', sort: true }, { key: 'active', label: 'Active' }],
    { name: `${kind}s`, actions: (r) => [can('reports.read') ? button('Statement', () => statement(r)) : null, can('masterdata.write') ? button('Edit', async () => partnerForm(kind, r)) : null] }));
}

export function productForm(row) {
  formModal(row ? 'Edit product' : 'New product', [
    { name: 'sku', label: 'SKU', value: row?.sku }, { name: 'name', label: 'Name', value: row?.name },
    { name: 'barcode', label: 'Barcode', value: row?.barcode, required: false }, { name: 'unit', label: 'Unit', value: row?.unit ?? 'unit' },
    { name: 'salePrice', label: 'Sale price', type: 'number', value: row?.sale_price ?? 0, min: 0 },
    { name: 'purchasePrice', label: 'Purchase price', type: 'number', value: row?.purchase_price ?? 0, min: 0 },
    { name: 'taxRate', label: 'Tax %', type: 'number', value: row?.tax_rate ?? 0, min: 0 },
    { name: 'reorderPoint', label: 'Reorder point', type: 'number', step: '0.0001', value: row?.reorder_point ?? 0, min: 0 },
    ...(row ? [] : [{ name: 'isStock', label: 'Stock item (untick for a service)', type: 'checkbox' }]),
    { name: 'active', label: 'Active', type: 'checkbox', value: row?.active },
  ], (v, run) => run(row ? `/products/${row.id}` : '/products', v, row ? 'PUT' : 'POST'));
}
export function products() {
  return page('Products', 'Stock quantity and value are updated only by documents and approved adjustments.',
    can('masterdata.write') ? button('New product', async () => productForm(), 'primary') : null,
    dataList('/products', [{ key: 'sku', label: 'SKU', sort: true }, { key: 'name', label: 'Name', sort: true }, { key: 'sale_price', label: 'Sale price', type: 'money', sort: true },
      { key: 'stock_qty', label: 'On hand', type: 'qty', sort: true }, { key: 'stock_value', label: 'Stock value', type: 'money' }, { key: 'low_stock', label: 'Low stock' }],
    { name: 'products', actions: (r) => (can('masterdata.write') ? button('Edit', async () => productForm(r)) : null) }));
}
