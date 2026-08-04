export function parseArguments(args: readonly string[]): { readonly values: Readonly<Record<string, string>>; readonly flags: ReadonlySet<string> } {
  const values: Record<string, string> = {}
  const flags = new Set<string>()
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (!argument?.startsWith("--")) throw new Error(`unexpected argument: ${argument ?? ""}`)
    const name = argument.slice(2)
    if (name === "dry-run") {
      flags.add(name)
      continue
    }
    const value = args[index + 1]
    if (!value || value.startsWith("--")) throw new Error(`missing value for --${name}`)
    if (name in values) throw new Error(`duplicate argument --${name}`)
    values[name] = value
    index += 1
  }
  return { values, flags }
}

export function required(values: Readonly<Record<string, string>>, name: string): string {
  const value = values[name]
  if (!value) throw new Error(`missing --${name}`)
  return value
}
