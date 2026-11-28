using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32;

internal static class WindowsNative {
    static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    static readonly SecurityIdentifier SystemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
    static readonly SecurityIdentifier AdminSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
    const FileSystemRights ModifyData = FileSystemRights.WriteData | FileSystemRights.AppendData | FileSystemRights.WriteAttributes |
        FileSystemRights.WriteExtendedAttributes | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles;
    const FileSystemRights ModifyAcl = ModifyData | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;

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

    static bool Trusted(SecurityIdentifier sid) { return User.Equals(sid) || SystemSid.Equals(sid) || AdminSid.Equals(sid); }

    static FileSystemSecurity Acl(string path, bool directory) {
        return directory ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
    }
    static void SetAcl(string path, bool directory, FileSystemSecurity acl) {
        if (directory) Directory.SetAccessControl(path, (DirectorySecurity)acl);
        else File.SetAccessControl(path, (FileSecurity)acl);
    }
    static bool Inspect(string path, string kind) {
        var flags = File.GetAttributes(path);
        if ((flags & FileAttributes.ReparsePoint) != 0) return false;
        bool directory = (flags & FileAttributes.Directory) != 0;
        if (directory != (kind == "dir" || kind == "sealed")) return false;
        var acl = Acl(path, directory);
        var owner = (SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier));
        if (!User.Equals(owner) && (kind != "file" || !AdminSid.Equals(owner) || !WindowsIdentity.GetCurrent().Owner.Equals(owner))) return false;
        FileSystemRights denied = 0, allowed = 0;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
            if ((rule.PropagationFlags & PropagationFlags.InheritOnly) != 0) continue;
            var sid = (SecurityIdentifier)rule.IdentityReference;
            if (rule.AccessControlType == AccessControlType.Allow) {
                if ((kind == "secret" && !sid.Equals(User)) || (!Trusted(sid) && (rule.FileSystemRights & ModifyAcl) != 0)) return false;
                if (sid.Equals(User)) allowed |= rule.FileSystemRights;
            } else if (sid.Equals(User)) denied |= rule.FileSystemRights;
        }
        if (kind == "secret") return acl.AreAccessRulesProtected && (allowed & FileSystemRights.ReadData) != 0;
        if (kind == "sealed") {
            var marker = Path.Combine(path, ".jaxon-release.json");
            return (denied & ModifyData) == ModifyData && File.Exists(marker) && (File.GetAttributes(marker) & FileAttributes.ReadOnly) != 0;
        }
        return true;
    }
    static T PrivateAcl<T>(bool directory, bool ownerOnly = false) where T : FileSystemSecurity, new() {
        var acl = new T();
        acl.SetOwner(User);
        acl.SetAccessRuleProtection(true, false);
        var inherit = directory ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None;
        foreach (var sid in ownerOnly ? new[] { User } : new[] { User, SystemSid, AdminSid })
            acl.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        return acl;
    }
    static void PrivateDirectory(string path) {
        // DirectorySecurity is used at creation time, before there is any private material.
        Directory.CreateDirectory(path, PrivateAcl<DirectorySecurity>(true));
        if (!Inspect(path, "dir")) throw new UnauthorizedAccessException("unsafe directory");
    }
    static void CreateSecret(string path, string value) {
        using (new FileStream(path, FileMode.CreateNew, FileSystemRights.FullControl, FileShare.None, 4096,
            FileOptions.None, PrivateAcl<FileSecurity>(false, true))) {}
        File.WriteAllText(path, value, new System.Text.UTF8Encoding(false));
    }
    static void CheckUnlocked(string path) {
        var flags = File.GetAttributes(path);
        if ((flags & FileAttributes.ReparsePoint) != 0) return;
        if ((flags & FileAttributes.Directory) != 0) {
            foreach (var child in Directory.GetFileSystemEntries(path)) CheckUnlocked(child);
        } else {
            using (File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {}
        }
    }

    static void SealTree(string root, bool seal) {
        var flags = File.GetAttributes(root);
        if ((flags & FileAttributes.ReparsePoint) != 0) return;
        bool directory = (flags & FileAttributes.Directory) != 0;
        var acl = Acl(root, directory);
        var owner = (SecurityIdentifier)acl.GetOwner(typeof(SecurityIdentifier));
        // Elevated npm/Node can create staging files under the token's default Administrators owner.
        // Only the checked private release tree is passed here; assign its final owner before publication.
        if (!User.Equals(owner) && (!AdminSid.Equals(owner) || !WindowsIdentity.GetCurrent().Owner.Equals(owner)))
            throw new UnauthorizedAccessException("Unexpected owner: " + root);
        if (seal && !User.Equals(owner)) acl.SetOwner(User);
        var deny = new FileSystemAccessRule(User, ModifyData, AccessControlType.Deny);
        if (!seal) {
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
                if (rule.AccessControlType != AccessControlType.Deny || !User.Equals(rule.IdentityReference) ||
                    rule.InheritanceFlags != InheritanceFlags.None || rule.FileSystemRights != deny.FileSystemRights) continue;
                acl.RemoveAccessRuleSpecific(rule);
                SetAcl(root, directory, acl);
                break;
            }
            if ((flags & FileAttributes.ReadOnly) != 0) File.SetAttributes(root, flags & ~FileAttributes.ReadOnly);
        }
        if (directory) foreach (var child in Directory.GetFileSystemEntries(root)) SealTree(child, seal);
        if (seal) {
            // A deny on the root and on every directory also protects children from replacement.
            if ((flags & FileAttributes.ReadOnly) == 0) File.SetAttributes(root, flags | FileAttributes.ReadOnly);
            acl.AddAccessRule(deny);
            SetAcl(root, directory, acl);
        }
    }

    static int Main(string[] args) {
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        try {
            switch (args[0]) {
                case "identity": case "args": case "terminate": return ProcessOperation(args);
                case "sid": Console.WriteLine(User.Value); break;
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
                case "inspect": return Inspect(args[1], args[2]) ? 0 : 1;
                case "mkdir": PrivateDirectory(args[1]); break;
                case "protect-file": SetAcl(args[1], false, PrivateAcl<FileSecurity>(false)); break;
                case "secret": CreateSecret(args[1], Console.In.ReadToEnd()); break;
                case "check-unlocked": CheckUnlocked(args[1]); break;
                case "seal": SealTree(args[1], true); break;
                case "unseal": SealTree(args[1], false); break;
                default: return 2;
            }
            return 0;
        } catch (Exception error) {
            if (args[0] == "inspect" && (error is FileNotFoundException || error is DirectoryNotFoundException)) return 1;
            Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
            var win32 = error.HResult & 0xffff;
            return win32 == 32 || win32 == 33 ? 3 : 2;
        }
    }
}
