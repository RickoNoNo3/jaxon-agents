using System;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32;

internal static class WindowsNative {
    static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint millis);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CommandLineToArgvW(string line, out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    static bool OwnedProcess(IntPtr handle) {
        IntPtr token;
        if (!OpenProcessToken(handle, 8, out token)) return false;
        try { using (var identity = new WindowsIdentity(token)) return User.Equals(identity.User); }
        finally { CloseHandle(token); }
    }

    static int ProcessOperation(string[] args) {
        int pid;
        if (!Int32.TryParse(args[1], out pid) || pid <= 1) return 2;
        bool terminate = args[0] == "terminate";
        var handle = OpenProcess(0x101000U | (terminate ? 1U : 0U), false, pid);
        if (handle == IntPtr.Zero) return 1;
        try {
            long birth, exit, kernel, cpu;
            if (!OwnedProcess(handle) || !GetProcessTimes(handle, out birth, out exit, out kernel, out cpu) ||
                WaitForSingleObject(handle, 0) != 258) return 1;
            if (terminate) {
                long expected;
                if (!Int64.TryParse(args[2], out expected) || birth != expected) return 1;
                // Identity and termination use the same kernel object, even if a PID is reused.
                return TerminateProcess(handle, args[3] == "SIGTERM" ? 143U : 137U) ? 0 : 1;
            }
            if (args[0] == "identity") { Console.WriteLine(birth); return 0; }
            using (var search = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId=" + pid))
            using (var rows = search.Get()) {
                foreach (ManagementObject row in rows) {
                    using (row) {
                        var command = row["CommandLine"] as string;
                        if (String.IsNullOrEmpty(command) || WaitForSingleObject(handle, 0) != 258) return 1;
                        int count;
                        var argv = CommandLineToArgvW(command, out count);
                        if (argv == IntPtr.Zero) return 1;
                        try { for (int i = 0; i < count; i++) Console.Write(Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size)) + "\0"); }
                        finally { LocalFree(argv); }
                        return 0;
                    }
                }
            }
            return 1;
        } finally { CloseHandle(handle); }
    }

    static int Main(string[] args) {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        try {
            switch (args[0]) {
                case "identity": case "args": case "terminate": return ProcessOperation(args);
                case "homes":
                    using (var profiles = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList")) {
                        if (profiles == null) break;
                        foreach (var sid in profiles.GetSubKeyNames()) {
                            if (sid == User.Value) continue;
                            using (var profile = profiles.OpenSubKey(sid)) {
                                var home = profile == null ? null : profile.GetValue("ProfileImagePath") as string;
                                if (!String.IsNullOrEmpty(home) && Path.IsPathRooted(home)) Console.WriteLine(home);
                            }
                        }
                    }
                    break;
                default: return 2;
            }
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
            return 2;
        }
    }
}
