import {
  allocationForLine,
  applyRecovery,
  cancelLine,
} from './team-warehouse-stock';

describe('team warehouse stock', () => {
  it('uses only the available good stock and releases the replaced reservation', () => {
    expect(allocationForLine(12, 4)).toEqual({
      central_qty: 8,
      leader_qty: 4,
      team_allocated_qty: 4,
    });
    expect(allocationForLine(2, 5)).toEqual({
      central_qty: 0,
      leader_qty: 2,
      team_allocated_qty: 2,
    });
  });

  it('releases only central units when cancelling a reserved line', () => {
    expect(cancelLine({ central_qty: 8, leader_qty: 4 })).toEqual({
      central_qty: 0,
      released_central_qty: { increment: 8 },
      leader_qty: 0,
      recovered_good_qty: { increment: 4 },
    });
  });

  it('tracks partial recovery and prevents recovery beyond what the TNV holds', () => {
    expect(applyRecovery(4, { good: 2, damaged: 1 })).toEqual({
      volunteer_qty: { decrement: 3 },
      recovered_good_qty: { increment: 2 },
      recovered_damaged_qty: { increment: 1 },
    });
    expect(() => applyRecovery(2, { good: 2, damaged: 1 })).toThrow();
    expect(() => applyRecovery(5, { good: 0, damaged: 0 })).toThrow();
  });
});
