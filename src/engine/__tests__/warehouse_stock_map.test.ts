import { describe, expect, it } from 'vitest';
import { computeWarehouseStockMap } from '../inventory.ts';
import type { InventoryMovement, Product, Warehouse } from '../types.ts';

const product = (id: string, stockQty: number) => ({ id, stockQty }) as Product;
const warehouses = [{ id: 'other' }, { id: 'main', isDefault: true }] as Warehouse[];
const move = (productId: string, warehouseId: string, qtyDelta: number) => ({ productId, warehouseId, qtyDelta }) as InventoryMovement;

describe('stock per warehouse', () => {
  it('shows opening stock that has no movement in the default warehouse, as the server does', () => {
    const map = computeWarehouseStockMap([product('opening', 40), product('moved', 5)], warehouses, [move('moved', 'other', 5)]);
    expect(map.opening).toEqual({ main: 40, other: 0 });
    expect(map.moved).toEqual({ main: 0, other: 5 });
  });

  it('keeps the opening stock of a product after part of it was transferred', () => {
    const map = computeWarehouseStockMap([product('p', 40)], warehouses, [move('p', 'main', -8), move('p', 'other', 8)]);
    expect(map.p).toEqual({ main: 32, other: 8 });
  });

  it('does not credit the default warehouse with movements the viewer was not sent', () => {
    const map = computeWarehouseStockMap([product('p', 40)], warehouses, [move('p', 'main', 10)], false);
    expect(map.p).toEqual({ main: 10, other: 0 });
  });
});
