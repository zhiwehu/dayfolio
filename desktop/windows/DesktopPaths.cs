using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

internal static class DesktopPaths
{
    // The Store manages this version-independent private LocalState directory.
    // Never silently reuse a portable diary: users migrate via an explicit ZIP.
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetCurrentPackageFamilyName(ref uint count, StringBuilder? name);
    internal static string? PackageFamily
    {
        get
        {
            uint count = 0;
            var result = GetCurrentPackageFamilyName(ref count, null);
            if (result == 15700) return null; // APPMODEL_ERROR_NO_PACKAGE
            if (result != 122 || count is < 2 or > 256) throw new IOException("Package identity unavailable");
            var name = new StringBuilder((int)count);
            if (GetCurrentPackageFamilyName(ref count, name) != 0) throw new IOException("Package identity unavailable");
            var family = name.ToString();
            if (family.Length == 0 || family.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                family.Contains('\\') || family.Contains('/') || family is "." or "..")
                throw new IOException("Invalid package identity");
            return family;
        }
    }
    internal static string ConnectionTool(string root) => PackageFamily == null
        ? Path.Combine(root, "connect", "dayfolio-connect.exe")
        : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Microsoft", "WindowsApps", "dayfolio-journal-connect.exe");
    internal static string Home
    {
        get
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!Path.IsPathFullyQualified(local)) throw new IOException("Private local data directory unavailable");
            var family = PackageFamily;
            return family == null ? Path.Combine(local, "Dayfolio Desktop") :
                Path.Combine(local, "Packages", family, "LocalState", "Dayfolio");
        }
    }
    internal static bool UnsafeEnvironmentKey(string key) =>
        key.StartsWith("DAYFOLIO_", StringComparison.OrdinalIgnoreCase) ||
        key.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase) ||
        key.StartsWith("SUPABASE_", StringComparison.OrdinalIgnoreCase) ||
        key.StartsWith("NEXT_PUBLIC_", StringComparison.OrdinalIgnoreCase) ||
        key.StartsWith("R2_", StringComparison.OrdinalIgnoreCase) ||
        new[] { "DATABASE_URL", "VERCEL", "PORT", "APP_ORIGIN", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY" }
            .Contains(key, StringComparer.OrdinalIgnoreCase);
    internal static string Instance => "Local\\Dayfolio-" + Convert.ToHexString(
        SHA256.HashData(Encoding.UTF8.GetBytes(WindowsIdentity.GetCurrent().User!.Value)))[..24];
    internal static string Marker => Path.Combine(Home, "desktop-running.json");
    internal static void EnsurePrivateHome()
    {
        var directory = new DirectoryInfo(Home);
        if (directory.Exists && directory.Attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("Invalid data directory");
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        var user = WindowsIdentity.GetCurrent().User!;
        foreach (var sid in new[] { user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null) })
            acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
        if (!directory.Exists) directory.Create(acl);
        else directory.SetAccessControl(acl);
    }
    internal record Running(int Port, int Pid, long Started);
    internal static void PublishRunning(Process node, int port)
    {
        var tmp = Marker + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(tmp, JsonSerializer.Serialize(new Running(port, node.Id,
                node.StartTime.ToUniversalTime().Ticks)), new UTF8Encoding(false));
            File.Move(tmp, Marker, true);
        }
        finally { if (File.Exists(tmp)) File.Delete(tmp); }
    }
    // Stale markers after crash or upgrade cannot authorize sending secrets to another service.
    internal static string RunningOrigin(string packageRoot)
    {
        var marker = JsonSerializer.Deserialize<Running>(File.ReadAllText(Marker))
            ?? throw new IOException();
        if (marker.Port is < 1024 or > 65535) throw new IOException();
        using var process = Process.GetProcessById(marker.Pid);
        if (process.HasExited || process.StartTime.ToUniversalTime().Ticks != marker.Started ||
            !string.Equals(Path.GetFullPath(process.MainModule!.FileName),
                Path.GetFullPath(Path.Combine(packageRoot, "runtime", "node.exe")),
                StringComparison.OrdinalIgnoreCase))
            throw new IOException("Dayfolio is not running");
        return "http://127.0.0.1:" + marker.Port;
    }
}
