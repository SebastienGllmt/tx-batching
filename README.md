# Setup

*Note*: this project requires having [deno](https://deno.com/) on your machine

```bash
deno install
```

# Run

1. Copy `.env.template` to a new file called `.env.`
1. Place your mnemonic in `.env` (NEVER SHARE THIS ANYWHERE)
1. Add your target addresses in `target.csv` (format: `<addr>,<token_amount>`)
1. Modify `index.ts` for any constants required
1. (for testing) `deno run dev`
1. (for production) `deno run prod`

# Auditing

As the program runs, it outputs to `result.csv` to track which address is covered by which transaction