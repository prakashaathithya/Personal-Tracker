-- Account balances, the per-account ledger, and bank reconciliation.
--
-- Balances used to be summed in the API from a plain `select` of every
-- transaction. PostgREST caps a response at 1000 rows, so once a user had more
-- than that, every balance silently left out the rest. These functions sum in
-- the database instead. All of them are SECURITY INVOKER: they run under the
-- caller's RLS, so a user only ever sees their own accounts and transactions.

-- The signed effect of every transaction on each account it touches:
-- income +, expense -, transfer - on the source and + on the destination.
create function public.account_movements()
returns table (
  account_id uuid,
  txn_id uuid,
  txn_date date,
  created_at timestamptz,
  delta numeric
)
language sql stable security invoker set search_path = public
as $$
  select t.account_id, t.id, t.txn_date, t.created_at,
         case when t.direction = 'income' then t.amount else -t.amount end
  from transactions t
  where t.account_id is not null
  union all
  select t.transfer_account_id, t.id, t.txn_date, t.created_at, t.amount
  from transactions t
  where t.direction = 'transfer' and t.transfer_account_id is not null;
$$;

-- Every account's balance at the end of p_as_of (today and future when null).
create function public.account_balances(p_as_of date default null)
returns table (account_id uuid, balance numeric)
language sql stable security invoker set search_path = public
as $$
  select a.id, a.opening_balance + coalesce(sum(m.delta), 0)
  from accounts a
  left join account_movements() m
    on m.account_id = a.id and (p_as_of is null or m.txn_date <= p_as_of)
  group by a.id, a.opening_balance;
$$;

-- Income minus expense per month, for the net worth trend. Transfers move
-- money between the user's own accounts, so they leave net worth unchanged.
create function public.net_worth_monthly_change()
returns table (month text, change numeric)
language sql stable security invoker set search_path = public
as $$
  select to_char(t.txn_date, 'YYYY-MM'),
         sum(case when t.direction = 'income' then t.amount else -t.amount end)
  from transactions t
  where t.direction <> 'transfer'
  group by 1;
$$;

-- One account's transactions, each with the balance right after it. The
-- running balance is taken over the account's whole history, so filtering or
-- paging the result (PostgREST applies both after the function) keeps it right.
create function public.account_ledger(p_account_id uuid)
returns table (
  id uuid,
  txn_date date,
  created_at timestamptz,
  description text,
  direction txn_direction,
  amount numeric,
  delta numeric,
  balance numeric,
  category_name text,
  other_account_name text
)
language sql stable security invoker set search_path = public
as $$
  select t.id, t.txn_date, t.created_at, t.description, t.direction, t.amount,
         m.delta,
         a.opening_balance + sum(m.delta) over (
           order by m.txn_date, m.created_at, m.txn_id
           rows between unbounded preceding and current row
         ),
         c.name,
         case
           when t.direction <> 'transfer' then null
           when t.account_id = p_account_id then ta.name
           else fa.name
         end
  from account_movements() m
  join accounts a on a.id = m.account_id
  join transactions t on t.id = m.txn_id
  left join categories c on c.id = t.category_id
  left join accounts fa on fa.id = t.account_id
  left join accounts ta on ta.id = t.transfer_account_id
  where m.account_id = p_account_id;
$$;

-- Balance before p_from, money in and out within the range, and balance at
-- the end of p_to. Either bound may be null for an open range.
create function public.account_period_summary(
  p_account_id uuid,
  p_from date default null,
  p_to date default null
)
returns table (opening numeric, money_in numeric, money_out numeric, closing numeric)
language sql stable security invoker set search_path = public
as $$
  select
    a.opening_balance + coalesce(sum(m.delta) filter (where m.txn_date < p_from), 0),
    coalesce(sum(m.delta) filter (
      where m.delta > 0
        and (p_from is null or m.txn_date >= p_from)
        and (p_to is null or m.txn_date <= p_to)
    ), 0),
    coalesce(-sum(m.delta) filter (
      where m.delta < 0
        and (p_from is null or m.txn_date >= p_from)
        and (p_to is null or m.txn_date <= p_to)
    ), 0),
    a.opening_balance + coalesce(sum(m.delta) filter (
      where p_to is null or m.txn_date <= p_to
    ), 0)
  from accounts a
  left join account_movements() m on m.account_id = a.id
  where a.id = p_account_id
  group by a.opening_balance;
$$;

create index if not exists transactions_transfer_account_idx
  on public.transactions (transfer_account_id);

-- A check of an account against the bank: the balance the bank showed on a
-- date, and what the app had for that date at the time. When they differed
-- and the user chose to fix it, adjustment_id is the transaction that closed
-- the gap.
create table public.account_reconciliations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  account_id uuid not null references public.accounts (id) on delete cascade,
  as_of date not null,
  bank_balance numeric(14, 2) not null,
  app_balance numeric(14, 2) not null,
  adjustment_id uuid references public.transactions (id) on delete set null,
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now()
);

alter table public.account_reconciliations enable row level security;
create policy "own reconciliations" on public.account_reconciliations
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create index account_reconciliations_account_idx
  on public.account_reconciliations (account_id, as_of desc, created_at desc);
