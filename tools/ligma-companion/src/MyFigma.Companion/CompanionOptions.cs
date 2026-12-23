using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace MyFigma.Companion;

public sealed record PiLaunch(string FileName, IReadOnlyList<string> Arguments, string WorkingDirectory, string? RawArguments = null);

public sealed class CompanionOptions
{
    public string WorkspacePath { get; init; } = FindWorkspaceRoot();
    public string SessionDirectory { get; init; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "MyFigma", "Companion", "sessions");
    public string ConfigPath { get; init; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "MyFigma", "Companion", "config.json");
    public string BridgeUrl { get; init; } = "http://127.0.0.1:3055";
    public string UsageBridgeExtensionPath { get; init; } = Path.Combine(
        AppContext.BaseDirectory, "pi-extension", "usage-bridge.js");
    public string? PiExecutable { get; init; }
    public IReadOnlyList<string>? PiPrefixArguments { get; init; }
    public bool UseStandardPiArguments { get; init; } = true;
    public string? PiSessionDirectoryOverride { get; init; }
    public string DefaultHotkey { get; init; } = "Alt+Q";
    public bool EnableTray { get; init; } = true;
    public bool EnableWindowTracking { get; init; } = true;
    public bool EnableHotkey { get; init; } = true;
    public bool StartVisible { get; init; } = true;
    public bool ShowStartupNotification { get; init; } = true;

    public string EffectiveSessionDirectory => PiSessionDirectoryOverride ?? SessionDirectory;

    public PiLaunch ResolvePiLaunch()
    {
        var standard = new List<string>
        {
            "--mode", "rpc",
            "--approve",
            "--no-mcp",
            "--session-dir", EffectiveSessionDirectory,
            "-e", UsageBridgeExtensionPath,
        };

        if (!string.IsNullOrWhiteSpace(PiExecutable))
        {
            var prefix = PiPrefixArguments ?? [];
            return new PiLaunch(PiExecutable, [.. prefix, .. (UseStandardPiArguments ? standard : [])], WorkspacePath);
        }

        var piBin = FindOnPath("pi.exe") ?? FindOnPath("pi.cmd")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".pi", "agent", "bin", "pi.cmd");
        if (!File.Exists(piBin))
        {
            throw new FileNotFoundException("未找到 Pi 命令。请安装 Pi，或设置 MYFIGMA_PI_COMMAND。", piBin);
        }

        if (string.Equals(Path.GetExtension(piBin), ".cmd", StringComparison.OrdinalIgnoreCase)
            || string.Equals(Path.GetExtension(piBin), ".bat", StringComparison.OrdinalIgnoreCase))
        {
            var launcher = Path.Combine(Path.GetDirectoryName(piBin)!, "pi-launcher.js");
            var node = FindOnPath("node.exe") ?? FindOnPath("node");
            if (File.Exists(launcher) && node is not null)
            {
                return new PiLaunch(node, [launcher, .. standard], WorkspacePath);
            }

            var commandLine = new StringBuilder();
            commandLine.Append('/').Append('d').Append(' ').Append('/').Append('s').Append(' ').Append('/').Append('c').Append(" \"");
            commandLine.Append('"').Append(piBin).Append('"');
            foreach (var arg in standard)
            {
                commandLine.Append(' ').Append(QuoteForCmd(arg));
            }
            commandLine.Append('"');
            return new PiLaunch(
                Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                [],
                WorkspacePath,
                commandLine.ToString());
        }

        return new PiLaunch(piBin, standard, WorkspacePath);
    }

    private static string QuoteForCmd(string value)
    {
        if (value.Length == 0)
        {
            return "\"\"";
        }
        if (value.All(c => !char.IsWhiteSpace(c) && c != '"' && c != '&' && c != '|' && c != '<' && c != '>' && c != '^'))
        {
            return value;
        }
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }

    public static string? FindOnPath(string fileName)
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (var dir in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                var candidate = Path.Combine(dir.Trim(), fileName);
                if (File.Exists(candidate))
                {
                    return Path.GetFullPath(candidate);
                }
            }
            catch (ArgumentException)
            {
                // Ignore malformed PATH entries.
            }
        }
        return null;
    }

    public static string FindWorkspaceRoot()
    {
        var fromEnv = Environment.GetEnvironmentVariable("MYFIGMA_WORKSPACE");
        if (!string.IsNullOrWhiteSpace(fromEnv) && Directory.Exists(fromEnv))
        {
            return Path.GetFullPath(fromEnv);
        }

        foreach (var start in new[] { Environment.CurrentDirectory, AppContext.BaseDirectory })
        {
            var dir = new DirectoryInfo(start);
            for (var i = 0; i < 10 && dir is not null; i++, dir = dir.Parent)
            {
                if (File.Exists(Path.Combine(dir.FullName, "AGENTS.md"))
                    && Directory.Exists(Path.Combine(dir.FullName, "tools"))
                    && (File.Exists(Path.Combine(dir.FullName, "README.md"))))
                {
                    return dir.FullName;
                }
            }
        }

        return Environment.CurrentDirectory;
    }
}

public sealed class CompanionSettingsStore(string path)
{
    public string Hotkey { get; set; } = "Alt+Q";

    public static CompanionSettingsStore Load(string path, string defaultHotkey)
    {
        var store = new CompanionSettingsStore(path) { Hotkey = defaultHotkey };
        try
        {
            if (File.Exists(path))
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(path, Encoding.UTF8));
                if (doc.RootElement.TryGetProperty("hotkey", out var el)
                    && el.ValueKind == JsonValueKind.String
                    && !string.IsNullOrWhiteSpace(el.GetString()))
                {
                    store.Hotkey = el.GetString()!;
                }
            }
        }
        catch (Exception)
        {
            // A broken personal config keeps the default hotkey.
        }
        return store;
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var json = JsonSerializer.Serialize(new Dictionary<string, object?> { ["hotkey"] = Hotkey },
                new JsonSerializerOptions { WriteIndented = true });
            File.WriteAllText(path, json, new UTF8Encoding(false));
        }
        catch (Exception)
        {
            // Config persistence is best effort; the live hotkey still works.
        }
    }
}

public static class GitWorkspaceInfo
{
    public static string? TryGetBranch(string workspace)
    {
        try
        {
            var gitDir = ResolveGitDir(workspace);
            if (gitDir is null)
            {
                return null;
            }
            var head = Path.Combine(gitDir, "HEAD");
            if (!File.Exists(head))
            {
                return null;
            }
            var text = File.ReadAllText(head).Trim();
            const string prefix = "ref: refs/heads/";
            return text.StartsWith(prefix, StringComparison.Ordinal) ? text[prefix.Length..] : text[..Math.Min(7, text.Length)];
        }
        catch (IOException)
        {
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static string? ResolveGitDir(string workspace)
    {
        var dotGit = Path.Combine(workspace, ".git");
        if (Directory.Exists(dotGit))
        {
            return dotGit;
        }
        if (File.Exists(dotGit))
        {
            var first = File.ReadLines(dotGit).FirstOrDefault()?.Trim();
            const string prefix = "gitdir:";
            if (first is not null && first.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                var relative = first[prefix.Length..].Trim();
                return Path.GetFullPath(Path.Combine(workspace, relative));
            }
        }
        return null;
    }
}
