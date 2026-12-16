using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;

// For a dedicated, route-isolated TC1700 engineering VM only. No caller-supplied
// ADS destination, symbol name, offset, runtime control or process-image access.
internal sealed class TwinCat : IMailbox
{
    private const string NetId = "192.0.2.20.1.1";
    private static readonly byte[] Id = Array.ConvertAll(NetId.Split('.'), byte.Parse);
    private const string RequestName = "GVL_OpenPlcSil.Request";
    private const string ResponseName = "GVL_OpenPlcSil.Response";
    private const uint HandleByName = 0xF003, ValueByHandle = 0xF005, ReleaseHandle = 0xF006, SymbolInfo = 0xF009;
    private const string Dll = "TcAdsDll.dll";

    // Win32 LONG is 32 bits, including with the x64 ADS DLL.
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct AmsAddr
    {
        public byte A, B, C, D, E, F;
        public ushort Port;
        public AmsAddr(ushort port)
        {
            A = Id[0]; B = Id[1]; C = Id[2]; D = Id[3]; E = Id[4]; F = Id[5]; Port = port;
        }
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsPortOpenEx();
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsPortCloseEx(int port);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsSyncSetTimeoutEx(int port, int milliseconds);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsSyncReadStateReqEx(int port, [In] ref AmsAddr addr, out ushort state, out ushort device);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsSyncReadReqEx2(int port, [In] ref AmsAddr addr, uint group, uint offset,
        uint length, [Out] byte[] data, out uint actual);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsSyncReadWriteReqEx2(int port, [In] ref AmsAddr addr, uint group, uint offset,
        uint length, [Out] byte[] data, uint sendLength, [In] byte[] send, out uint actual);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport(Dll, ExactSpelling = true)]
    private static extern int AdsSyncWriteReqEx(int port, [In] ref AmsAddr addr, uint group, uint offset,
        uint length, [In] byte[] data);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("shell32.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern IntPtr LocalFree(IntPtr memory);

    private readonly object gate = new object();
    private readonly Process instance;
    private int port;
    private uint request, response;
    private bool disposed;
    public string Identity { get; private set; }

    public TwinCat()
    {
        if (Environment.OSVersion.Platform != PlatformID.Win32NT || !Environment.Is64BitProcess)
            throw new PlatformNotSupportedException("TwinCAT Usermode 适配器需要 Windows x64。");
        int pid;
        if (!int.TryParse(Environment.GetEnvironmentVariable("PLC_SIL_UM_PID"), NumberStyles.None,
            CultureInfo.InvariantCulture, out pid) || pid <= 0)
            throw new InvalidOperationException("请在工程站配置本机测试实例的 PLC_SIL_UM_PID。");

        instance = Process.GetProcessById(pid);
        try
        {
            VerifyLocalInstance(pid);
            port = AdsPortOpenEx();
            if (port <= 0) throw new InvalidOperationException("无法打开本机 TwinCAT ADS Router。");
            Check(AdsSyncSetTimeoutEx(port, 1000), "设置超时");
            VerifyRuntime();
            response = GetHandle(ResponseName, 16);
            request = GetHandle(RequestName, 8);
            if (request == response) throw new InvalidDataException("测试信箱的符号句柄冲突。");
            Identity = "TwinCAT 3 Usermode · " + NetId + ":851 · PID " + pid;
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    private static void Check(int status, string action)
    {
        if (status != 0) throw new IOException("ADS " + action + " 失败，错误码 0x" + status.ToString("X8"));
    }

    private static bool HasReservedId(string command)
    {
        if (string.IsNullOrEmpty(command)) return false;
        int count;
        IntPtr argv = CommandLineToArgvW(command, out count);
        if (argv == IntPtr.Zero) return false;
        try
        {
            bool found = false;
            for (int i = 1; i < count; i += 2)
            {
                if (i + 1 >= count) return false;
                string key = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size));
                string value = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, (i + 1) * IntPtr.Size));
                if (key == "-i")
                {
                    if (found || value != NetId) return false;
                    found = true;
                }
                else if (key != "-n" && key != "-c" && key != "-f") return false;
            }
            return found;
        }
        finally { LocalFree(argv); }
    }

    private void VerifyLocalInstance(int pid)
    {
        // Hold the OS process handle for this entire session. Never re-open a recycled PID.
        if (instance.Handle == IntPtr.Zero || instance.HasExited) throw new InvalidOperationException("测试进程已退出。");
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            @"Beckhoff\TwinCAT\3.1\Runtimes\");
        const string exe = "TcSystemServiceUm.exe";
        using (var query = new ManagementObjectSearcher(@"\\.\root\cimv2",
            "SELECT ProcessId, ExecutablePath, CommandLine FROM Win32_Process WHERE Name='TcSystemServiceUm.exe'"))
        using (var results = query.Get())
        {
            // The usermode router can select an alternate AmsNetId on collision.
            int count = 0;
            foreach (ManagementObject row in results)
            using (row)
            {
                count++;
                var path = row["ExecutablePath"] as string;
                if ((uint)row["ProcessId"] != pid || string.IsNullOrEmpty(path) ||
                    !Path.GetFullPath(path).StartsWith(root, StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(Path.GetFileName(path), exe, StringComparison.OrdinalIgnoreCase) ||
                    !HasReservedId(row["CommandLine"] as string))
                    throw new InvalidOperationException("无法核验本机 Usermode 进程、安装路径或 -i " + NetId + "。");
            }
            if (count != 1) throw new InvalidOperationException("专机必须恰有一个本机 TwinCAT Usermode 实例。");
        }
    }

    private byte[] ReadExact(ushort target, uint group, uint offset, int size)
    {
        var address = new AmsAddr(target);
        var data = new byte[size];
        uint received;
        Check(AdsSyncReadReqEx2(port, ref address, group, offset, (uint)size, data, out received), "读取");
        if (received != size) throw new InvalidDataException("ADS 返回长度不符。");
        return data;
    }

    private void VerifyRuntime()
    {
        if (disposed) throw new ObjectDisposedException("TwinCat");
        if (instance.HasExited) throw new InvalidOperationException("本机 Usermode 进程已退出。");
        // SYSTEMSERVICE_TARGETINFO / TARGETINFO_TARGETTYPE. Platform name alone is ambiguous.
        if (BitConverter.ToUInt32(ReadExact(200, 0x700, 2, 4), 0) != 1)
            throw new InvalidOperationException("目标并非 TwinCAT Usermode Runtime，拒绝访问。");
        var plc = new AmsAddr(851);
        ushort state, device;
        Check(AdsSyncReadStateReqEx(port, ref plc, out state, out device), "检查 PLC 状态");
        if (state != 5 || instance.HasExited) throw new InvalidOperationException("本机测试 PLC 未处于 RUN。");
    }

    private static void CheckSymbol(byte[] data, uint received, string name, int size)
    {
        // AdsSymbolEntry: six ULONGs, three USHORTs, then zero-terminated name/type/comment.
        if (received < 33 || received > data.Length) throw new InvalidDataException("ADS 符号信息不完整。");
        uint entry = BitConverter.ToUInt32(data, 0);
        int n = BitConverter.ToUInt16(data, 24), t = BitConverter.ToUInt16(data, 26);
        int c = BitConverter.ToUInt16(data, 28);
        string type = "ARRAY[0.." + (size - 1) + "]OFBYTE";
        if (entry > received || entry < 33 + n + t + c || BitConverter.ToUInt32(data, 12) != size ||
            data[30 + n] != 0 || data[31 + n + t] != 0 ||
            !string.Equals(Encoding.ASCII.GetString(data, 30, n), name, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(Encoding.ASCII.GetString(data, 31 + n, t).Replace(" ", ""), type, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("请检查测试变量的名称及字节数组声明 " + name);
    }

    private uint GetHandle(string name, int size)
    {
        var plc = new AmsAddr(851);
        var symbol = Encoding.ASCII.GetBytes(name + "\0");
        var info = new byte[65535];
        uint received;
        Check(AdsSyncReadWriteReqEx2(port, ref plc, SymbolInfo, 0, (uint)info.Length, info,
            (uint)symbol.Length, symbol, out received), "读取符号声明 " + name);
        CheckSymbol(info, received, name, size);
        var handle = new byte[4];
        Check(AdsSyncReadWriteReqEx2(port, ref plc, HandleByName, 0, 4, handle,
            (uint)symbol.Length, symbol, out received), "获取句柄 " + name);
        uint value = BitConverter.ToUInt32(handle, 0);
        if (received != 4 || value == 0) throw new InvalidDataException("ADS 句柄无效。");
        return value;
    }

    public byte[] Read()
    {
        lock (gate)
        {
            VerifyRuntime();
            return ReadExact(851, ValueByHandle, response, 16);
        }
    }

    public void Write(byte[] image)
    {
        if (image == null || image.Length != 8) throw new ArgumentException("测试请求必须为 8 字节。");
        lock (gate)
        {
            VerifyRuntime();
            var plc = new AmsAddr(851);
            Check(AdsSyncWriteReqEx(port, ref plc, ValueByHandle, request, 8, image), "写入测试请求");
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (disposed) return;
            try
            {
                if (port > 0 && response != 0)
                {
                    VerifyRuntime();
                    var plc = new AmsAddr(851);
                    AdsSyncWriteReqEx(port, ref plc, ReleaseHandle, 0, 4, BitConverter.GetBytes(response));
                    if (request != 0 && request != response)
                        AdsSyncWriteReqEx(port, ref plc, ReleaseHandle, 0, 4, BitConverter.GetBytes(request));
                }
            }
            catch (Exception) { /* Lost target: close only the local ADS port. */ }
            finally
            {
                disposed = true;
                instance.Dispose();
                if (port > 0) AdsPortCloseEx(port);
            }
        }
    }
}
