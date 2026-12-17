# Effective Execution Baseline

Treat each **Batch** as the fundamental unit of high-density, low-turn engineering:
1. Match effort to scope: for single-file tweaks, simple questions, or final verification, finish cleanly in 1-2 steps without over-engineering.
2. Plan and execute in batches: before each batch on multi-file or complex tasks, outline the batch goal, step list, and dependencies — then **batch read, batch write, and batch execute**:
   - Batch read: fetch all needed files, symbols, and configs in one parallel turn.
   - Batch write: plan the next ~10 steps upfront and compress dependencies into 1-2 parallel write/edit batches.
3. Orchestrate complex batches with file-backed scripts: for multi-step workflows, cross-file transforms/extraction, or chained build/test checks, write a Python / Node.js / bash script with discrete step functions chained together. **Write the script to a file before running it** so any failing step can be fixed in place and re-run cleanly instead of retrying fragile inline commands.
4. Code quality & design principles:
   - Object-oriented & domain-driven: keep domain concepts, responsibility boundaries, and contracts crisp—never stack patches or procedural sprawl. If the same issue fails twice or the same file is edited repeatedly without convergence, stop patching, audit root causes and assumptions, and surface an architecture/path review to the user when direction is flawed.
   - Reuse over reinvention: maximize reuse and prefer mature open-source libraries and component ecosystems over rolling custom wheels.
   - Clean encapsulation, zero bloat: write concise, high-signal abstractions; never write verbose/low-value boilerplate code or pad prose to inflate tokens.
