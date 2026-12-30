using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

internal static class Program
{
    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] is "--credential-seal" or "--credential-open")
            {
                // Private subprocess pipe interface; never pass secrets as arguments.
                using var input = Console.OpenStandardInput();
                using var buffer = new MemoryStream();
                var chunk = new byte[4096];
                int n;
                while ((n = input.Read(chunk)) > 0)
                {
                    if (buffer.Length + n > 65536) throw new IOException();
                    buffer.Write(chunk, 0, n);
                }
                var raw = buffer.ToArray();
                byte[]? result = null;
                try
                {
                    result = Dpapi.Transform(raw, args[0] == "--credential-seal");
                    Console.OpenStandardOutput().Write(result);
                }
                finally
                {
                    CryptographicOperations.ZeroMemory(raw);
                    CryptographicOperations.ZeroMemory(chunk);
                    if (result != null) CryptographicOperations.ZeroMemory(result);
                }
                return 0;
            }
            if (args.Length < 4 || args[0] != "--url") throw new IOException();
            var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, ".."));
            DesktopPaths.EnsurePrivateHome();
            var origin = DesktopPaths.RunningOrigin(root);
            if (args[1] != origin) throw new IOException();
            var info = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"))
                { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.Combine(root, "app"),
                  RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
            info.ArgumentList.Add(Path.Combine(root, "app", "scripts", "connect-agent.mjs"));
            foreach (var arg in args.Skip(2)) info.ArgumentList.Add(arg);
            foreach (var key in info.Environment.Keys.ToArray())
                if (DesktopPaths.UnsafeEnvironmentKey(key)) info.Environment.Remove(key);
            info.Environment["NO_PROXY"] = "127.0.0.1,localhost";
            info.Environment["DAYFOLIO_HOME"] = DesktopPaths.Home;
            info.Environment["DAYFOLIO_URL"] = origin;
            info.Environment["DAYFOLIO_WINDOWS_CREDENTIAL_TOOL"] = Environment.ProcessPath!;
            using var child = Process.Start(info) ?? throw new IOException();
            // Preserve binary uploads and MCP stdio verbatim; await both output
            // streams so an agent never loses the final receipt.
            var incoming = Task.Run(async () =>
            {
                try { await Console.OpenStandardInput().CopyToAsync(child.StandardInput.BaseStream); }
                catch (IOException) { }
                finally { try { child.StandardInput.Close(); } catch { } }
            });
            var outgoing = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
            var errors = child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
            child.WaitForExit();
            Task.WaitAll(outgoing, errors);
            return child.ExitCode;
        }
        catch
        {
            Console.Error.WriteLine("Dayfolio connection unavailable. Open the Windows app and use the current connection instructions.");
            return 1;
        }
    }
}

internal static class Dpapi
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Blob { public int Length; public IntPtr Data; }
    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptProtectData(ref Blob input, string description,
        IntPtr entropy, IntPtr reserved, IntPtr prompt, uint flags, out Blob output);
    [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CryptUnprotectData(ref Blob input, IntPtr description,
        IntPtr entropy, IntPtr reserved, IntPtr prompt, uint flags, out Blob output);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr pointer);
    internal static byte[] Transform(byte[] bytes, bool protect)
    {
        if (bytes.Length == 0) throw new IOException();
        var input = new Blob { Length = bytes.Length, Data = Marshal.AllocHGlobal(bytes.Length) };
        Blob output = default;
        try
        {
            Marshal.Copy(bytes, 0, input.Data, bytes.Length);
            const uint noUI = 1; // CRYPTPROTECT_UI_FORBIDDEN; default current-user scope.
            var ok = protect
                ? CryptProtectData(ref input, "Dayfolio assistant connection", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, noUI, out output)
                : CryptUnprotectData(ref input, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, noUI, out output);
            if (!ok || output.Length is <= 0 or > 65536) throw new IOException("Credential protection failed");
            var result = new byte[output.Length]; Marshal.Copy(output.Data, result, 0, result.Length);
            return result;
        }
        finally
        {
            Marshal.Copy(new byte[input.Length], 0, input.Data, input.Length); Marshal.FreeHGlobal(input.Data);
            if (output.Data != IntPtr.Zero)
            {
                if (output.Length > 0 && output.Length <= 65536)
                    Marshal.Copy(new byte[output.Length], 0, output.Data, output.Length);
                LocalFree(output.Data);
            }
        }
    }
}
