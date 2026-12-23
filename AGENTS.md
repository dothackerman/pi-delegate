Use the [glossary](GLOSSARY.md) for domain terms. Follow its guidance on terms to avoid.

Before changing delegation behaviour, read the relevant [architecture decisions](docs/adr).

When changing `delegate` or `supervise`, check the [runtime schemas](src/tools.ts), [typed contract](design/interface.ts), [examples](design/examples.ts) and [README](README.md) for agreement on inputs, outputs and behaviour.

Keep [SDK experiments](experiment/README.md) isolated from the extension runtime.
