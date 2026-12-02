import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ListTransactionsQuery } from './transactions.controller';

const parse = (planned?: string) =>
  plainToInstance(
    ListTransactionsQuery,
    planned === undefined ? {} : { planned },
  );

describe('ListTransactionsQuery', () => {
  it('reads planned from its query-string form', () => {
    expect(parse('true').planned).toBe(true);
    expect(parse('false').planned).toBe(false);
    expect(parse().planned).toBeUndefined();
  });

  it('rejects anything else', () => {
    expect(validateSync(parse('maybe'))).toHaveLength(1);
    expect(validateSync(parse('false'))).toHaveLength(0);
  });
});
