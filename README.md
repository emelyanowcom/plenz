# PLenz

**Turn messy bank statements and payment exports into a P&L.** Built at Supabase Builder Day, Austin.

Drop in a bank statement CSV, a Stripe export, a Square sales summary or any spreadsheet. PLenz:

1. **Maps columns with AI**, so any bank or processor format works.
2. **Prevents double counting**: processor payouts in the bank are treated as transfers, and processor fees become expenses.
3. **Categorizes by counterparty** in batches and **asks you only what it can't guess** (e.g. "Zelle to John Smith, $2,400 monthly: contractor, payroll or owner draw?").
4. **Remembers your answers** as rules in Supabase, so the next upload is categorized automatically.
5. Builds a **monthly P&L**: revenue, COGS, gross profit, OpEx, net income, with balance-sheet items excluded.

## Stack
- Next.js on Vercel
- Supabase: Postgres with row-level security (transactions, rules, questions, uploads), Storage for raw files, anonymous Auth for an isolated workspace per visitor
- LLM via OpenRouter (`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`)

Try the demo coffee shop data (Chase + Stripe + Square, Sep–Nov) from the home page.

**Live:** https://spbsaustin.vercel.app
