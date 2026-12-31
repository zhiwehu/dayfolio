using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

internal static class Program
{
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        if (args.SequenceEqual(new[] { "--quit" }))
        {
            try { using var signal = EventWaitHandle.OpenExisting(DesktopPaths.Instance + "-quit"); signal.Set(); }
            catch (WaitHandleCannotBeOpenedException) { }
            return;
        }
        if (args.SequenceEqual(new[] { "--check-release-menu" }))
        {
            // Native package smoke invokes the actual click handler with a
            // local recorder; do not open any browser or start local services.
            string? selected = null;
            using var item = Launcher.ReleaseMenuItem(url => selected = url);
            if (selected != null || item.Text != "查看正式版本… / View releases" || !item.Enabled) { Environment.ExitCode = 1; return; }
            item.PerformClick();
            if (selected != "https://github.com/zhiwehu/dayfolio/releases") Environment.ExitCode = 1;
            return;
        }
        if (args.Length > 0 && !args.SequenceEqual(new[] { "--no-browser" })) return;
        using var single = new Mutex(true, DesktopPaths.Instance, out var first);
        if (!first)
        {
            MessageBox.Show("Dayfolio is already running. Open it from the taskbar or notification area.", "Dayfolio");
            return;
        }
        try
        {
            DesktopPaths.EnsurePrivateHome();
            using var app = new Launcher(args.Length == 0);
            Application.Run(app);
        }
        catch { MessageBox.Show("Dayfolio could not start. Your saved journal has not been deleted.", "Dayfolio"); }
    }
}

internal sealed class Launcher : Form
{
    private readonly Label status = new() { Text = "正在打开手账… / Starting your journal", AutoSize = true };
    private readonly Button open = new() { Text = "打开手账 / Open journal", AutoSize = true, Enabled = false };
    private readonly Button quit = new() { Text = "退出 / Quit", AutoSize = true };
    private readonly NotifyIcon tray;
    private readonly ToolStripMenuItem trayOpen = new("打开手账 / Open journal") { Enabled = false };
    private readonly EventWaitHandle quitSignal = new(false, EventResetMode.AutoReset, DesktopPaths.Instance + "-quit");
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 250 };
    private readonly bool autoOpen;
    private Process? node;
    private SafeFileHandle? job;
    private string? origin;
    private bool closing;
    private DateTime started;

    public Launcher(bool autoOpen)
    {
        this.autoOpen = autoOpen;
        Text = "Dayfolio";
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Environment.ProcessPath!) ?? SystemIcons.Application;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(420, 150);
        FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false;
        var controls = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(20),
            FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true };
        controls.Controls.AddRange(new Control[] { status, open, quit }); Controls.Add(controls);
        open.Click += (_, _) => OpenJournal(); quit.Click += (_, _) => Close();
        tray = new NotifyIcon { Icon = Icon, Visible = true, Text = "Dayfolio" };
        var menu = new ContextMenuStrip();
        menu.Items.Add(trayOpen);
        menu.Items.Add(ReleaseMenuItem(OpenReleases));
        menu.Items.Add("退出 Dayfolio / Quit", null, (_, _) => Close());
        tray.ContextMenuStrip = menu;
        trayOpen.Click += (_, _) => OpenJournal();
        tray.DoubleClick += (_, _) => { Show(); Activate(); OpenJournal(); };
        Shown += (_, _) => StartService();
        timer.Tick += (_, _) =>
        {
            if (quitSignal.WaitOne(0)) { Close(); return; }
            if (origin == null && DateTime.UtcNow - started > TimeSpan.FromSeconds(60)) Fail();
        };
    }

    private void StartService()
    {
        try
        {
            File.Delete(DesktopPaths.Marker);
            var root = AppContext.BaseDirectory;
            var info = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"))
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                WorkingDirectory = Path.Combine(root, "app")
            };
            info.ArgumentList.Add(Path.Combine(root, "app", "scripts", "desktop-windows.mjs"));
            // Do not inherit hosted data or environment-defined desktop locations.
            foreach (var key in info.Environment.Keys.ToArray())
                if (DesktopPaths.UnsafeEnvironmentKey(key)) info.Environment.Remove(key);
            info.Environment["NO_PROXY"] = "127.0.0.1,localhost";
            info.Environment["DAYFOLIO_HOME"] = DesktopPaths.Home;
            info.Environment["DAYFOLIO_DESKTOP_HELPER"] = Path.Combine(root, "connect", "dayfolio-connect.exe");
            info.Environment["NODE_ENV"] = "production";
            info.Environment["NEXT_TELEMETRY_DISABLED"] = "1";
            job = NativeJob.Create();
            node = new Process { StartInfo = info, EnableRaisingEvents = true };
            node.OutputDataReceived += (_, e) =>
            {
                if (e.Data is { } line && line.StartsWith("DAYFOLIO_READY ", StringComparison.Ordinal))
                    OnUI(() => Ready(line[15..]));
            };
            node.ErrorDataReceived += (_, _) => { }; // Never log service output or private paths.
            node.Exited += (_, _) => OnUI(() => { if (!closing) Fail(); });
            if (!node.Start()) throw new IOException();
            NativeJob.Assign(job, node.Handle); // Startup gate prevents spawning before ownership.
            node.BeginOutputReadLine(); node.BeginErrorReadLine();
            node.StandardInput.WriteLine("START"); node.StandardInput.Flush();
            started = DateTime.UtcNow; timer.Start();
        }
        catch { Fail(); }
    }
    private void OnUI(Action callback)
    {
        if (!IsDisposed && IsHandleCreated)
            try { BeginInvoke(callback); } catch (InvalidOperationException) { }
    }
    private void Ready(string text)
    {
        if (closing || origin != null || node == null ||
            !Uri.TryCreate(text, UriKind.Absolute, out var url) || url.Scheme != "http" ||
            url.Host != "127.0.0.1" || url.Port is < 1024 or > 65535 ||
            url.UserInfo.Length != 0 || url.Query.Length != 0 || url.Fragment.Length != 0 ||
            url.AbsolutePath != "/") return;
        try
        {
            DesktopPaths.PublishRunning(node, url.Port);
            origin = "http://127.0.0.1:" + url.Port;
            status.Text = "手账正在运行 / Journal is running";
            open.Enabled = trayOpen.Enabled = true;
            if (autoOpen) OpenJournal();
        }
        catch { Fail(); }
    }
    internal static ToolStripMenuItem ReleaseMenuItem(Action<string> open)
    {
        const string releasesUrl = "https://github.com/zhiwehu/dayfolio/releases";
        var item = new ToolStripMenuItem("查看正式版本… / View releases");
        item.Click += (_, _) => open(releasesUrl);
        return item;
    }
    private void OpenReleases(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch { MessageBox.Show("无法打开浏览器 / Could not open your browser. Visit Dayfolio GitHub Releases.", "Dayfolio"); }
    }
    private void OpenJournal()
    {
        if (origin == null) return;
        try { Process.Start(new ProcessStartInfo(origin) { UseShellExecute = true }); }
        catch { status.Text = "无法打开浏览器 / Could not open your browser"; }
    }
    private void Fail()
    {
        if (closing) return;
        status.Text = "未能打开手账，请退出后重试 / Start failed";
        open.Enabled = trayOpen.Enabled = false;
        origin = null;
        StopService();
        timer.Start();
        started = DateTime.MaxValue;
    }
    private void StopService()
    {
        try { File.Delete(DesktopPaths.Marker); } catch { }
        if (node is { } process)
        {
            try
            {
                if (!process.HasExited)
                {
                    process.StandardInput.WriteLine("STOP"); process.StandardInput.Flush();
                    if (!process.WaitForExit(8000)) process.Kill(entireProcessTree: true);
                }
            }
            catch { try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { } }
            process.Dispose(); node = null;
        }
        job?.Dispose(); job = null; // Kill-on-close also covers forced launcher termination.
    }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        closing = true; timer.Stop(); tray.Visible = false;
        StopService(); base.OnFormClosing(e);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) { timer.Dispose(); tray.Dispose(); quitSignal.Dispose(); job?.Dispose(); node?.Dispose(); }
        base.Dispose(disposing);
    }
}

internal static class NativeJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Basic
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorking, MaxWorking;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct IO { public ulong ReadOperation, WriteOperation, OtherOperation, ReadTransfer, WriteTransfer, OtherTransfer; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Extended
    {
        public Basic Limit;
        public IO Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attrs, string? name);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int infoClass, ref Extended value, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    internal static SafeFileHandle Create()
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        var limits = new Extended { Limit = new Basic { Flags = 0x2000 } }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (job.IsInvalid || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf<Extended>()))
        { job.Dispose(); throw new IOException("Cannot own local service process"); }
        return job;
    }
    internal static void Assign(SafeFileHandle job, IntPtr process)
    {
        if (!AssignProcessToJobObject(job, process)) throw new IOException("Cannot own local service process");
    }
}
