# Project kickoff

1. A maintainer creates a private project using `scripts/repository.py create`.
   Never use a public repository or a freelancer-owned replacement. The reusable
   starter itself stays private and is never enrolled in template publication.
2. Before assignment, write the complete agreed scope in `docs/scope.md`: approved
   app name, capacity, roles, workflows, calculations, provider dependencies,
   exclusions, price, timeline and acceptance evidence. This does not reduce the
   Upwork scope or authorize additional costs. Mark each requirement Pending.
3. Confirm `main` requires `policy`, `app`, `production`, fresh maintainer review
   and code-owner approval. CODEOWNERS must name an actual maintainer with write
   access. Do not give the freelancer admin/bypass privileges. Only grant access
   to the exact repository after the recipient is authorized.
4. Wait for green CI on the initialized commit. Connect this existing GitHub repo
   as the canonical source in Neander using the actual account/App access; a URL
   or an unrelated terminal login is not proof of Neander access. Verify the
   freelancer can fetch, work on a branch, push and open a PR through Neander.
5. The first small PR proves the workflow. A deliberate failing check must block
   merging; after a legitimate fix, maintainer review and passing CI permit merge.
   This pilot is required before claiming Neander/GitHub end-to-end readiness.
6. Add features and meaningful acceptance tests incrementally. Test real roles,
   company boundaries, recovery, concurrency, calculations and mobile flows as
   the scope requires. Do not keep a green placeholder in place of those tests.
7. Review the delivery while the repository is PRIVATE. Require the complete bug
   spreadsheet, test/evidence matrix, agreed mobile evidence, provider/setup
   guide and source-based handover. Record acceptance only after user approval.
8. A later user-authorized public release follows docs/acceptance.md. Registering
   the finished app in the Neander template library is separate, through the
   private maintainer publisher after acceptance.

## Publish compatibility

Neander desktop Publish currently pushes the source branch, merges it into main
and pushes the merged revision before deployment. Protected-main rules may reject
that direct path. Verify Publish from the already reviewed main revision in the
pilot. Do not bypass reviews/checks to accommodate it. If the shipped client cannot
publish approved main, report that integration blocker for a product change.
This boilerplate's container tests do not prove that desktop integration.
