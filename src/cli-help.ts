export const CLI_HELP = `JaXon Agents — persistent coding-agent Stations

Usage: jaxon-agents [command] [options]

Commands:
  (no command)                 Run the stdio MCP relay and start the daemon if needed
  console [options]            Ensure the daemon is running and print the Web Console guide
  status                       Print daemon status as JSON
  --version, version [--json]  Print version information
  upgrade [options]            Discover or apply upgrades (npm installations)

Options:
  -h, --help                   Show this help and exit

Run "jaxon-agents console --help" for console options.
`;

export const CONSOLE_HELP = `Ensure the daemon is running and print the local Web Console guide.

Usage: jaxon-agents console [--json] [--open|--no-open]

Options:
  --json        Print the console address and page links as JSON; never opens a browser
  --open        Open the console in a local GUI browser after printing the guide
  --no-open     Print the guide without opening a browser (the default)
  -h, --help    Show this help and exit

The console listens on loopback only. Remote users should forward the printed port.
`;

export const isHelp = (args: string[]) => args.length === 1 && (args[0] === "--help" || args[0] === "-h");
