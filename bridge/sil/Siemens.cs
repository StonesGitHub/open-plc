using Microsoft.Win32;
using System;
using System.IO;
using System.Linq;
using System.Reflection;

// Siemens S7-PLCSIM Advanced API V8.0, A5E53246567-AE, §§ 4.1, 4.3, 7.1, 9.1, 9.3, 9.6.
// This adapter only binds an existing local Softbus instance. The caller validates
// the application protocol and its version before sending any input.
internal sealed class Siemens : IMailbox
{
    private const uint InputBytes = 8;
    private const uint OutputBytes = 16;
    private readonly string name;
    private readonly uint id;
    private readonly object instance;
    private readonly Type contract;
    private readonly PropertyInfo input;
    private readonly PropertyInfo output;
    private readonly MethodInfo readBytes;
    private readonly MethodInfo writeBytes;
    private bool faulted;
    private bool disposed;

    public string Identity { get; }

    public Siemens() : this(InstanceName(), LocalManager()) { }

    private static string InstanceName()
    {
        string requested = Environment.GetEnvironmentVariable("PLC_PLCSIM_INSTANCE");
        if (String.IsNullOrWhiteSpace(requested) || requested != requested.Trim() || requested.Any(Char.IsControl))
            throw new InvalidOperationException("请在仿真工程站设置 PLC_PLCSIM_INSTANCE，指定准确的本机虚拟实例名");
        return requested;
    }

    private static Type LocalManager()
    {
        if (Environment.OSVersion.Platform != PlatformID.Win32NT || !Environment.Is64BitProcess)
            throw new PlatformNotSupportedException("S7-PLCSIM Advanced 适配器需要 Windows x64 进程");
        const string key = @"HKEY_LOCAL_MACHINE\SOFTWARE\Wow6432Node\Siemens\Shared Tools\PLCSIMADV_SimRT";
        string root = Registry.GetValue(key, "Path", null) as string;
        if (String.IsNullOrWhiteSpace(root))
            root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonProgramFilesX86),
                @"Siemens\PLCSIMADV");
        if (root.Length < 3 || root[1] != ':' || (root[2] != '\\' && root[2] != '/') ||
            new DriveInfo(root.Substring(0, 3)).DriveType != DriveType.Fixed)
            throw new InvalidOperationException("仅从本机安装目录加载 PLCSIM Advanced");
        string path = Path.GetFullPath(Path.Combine(root, @"API\8.0\Siemens.Simatic.Simulation.Runtime.Api.x64.dll"));
        if (!File.Exists(path)) throw new FileNotFoundException("未找到 S7-PLCSIM Advanced V8.0 x64 API", path);
        return Assembly.LoadFile(path).GetType("Siemens.Simatic.Simulation.Runtime.SimulationRuntimeManager", true);
    }

    // Use the public return type, not the concrete object, for C++/CLI interfaces.
    private Siemens(string requested, Type manager)
    {
        name = requested;
        var create = manager.GetMethod("CreateInterface", BindingFlags.Public | BindingFlags.Static,
            null, new[] { typeof(string) }, null) ?? throw new MissingMethodException(manager.FullName, "CreateInterface(string)");
        contract = create.ReturnType;
        input = Property(contract, "InputArea");
        output = Property(contract, "OutputArea");
        readBytes = Method(output.PropertyType, "ReadBytes", typeof(uint), typeof(uint));
        writeBytes = Method(input.PropertyType, "WriteBytes", typeof(uint), typeof(byte[]));
        if (readBytes.ReturnType != typeof(byte[]) || writeBytes.ReturnType != typeof(uint))
            throw new NotSupportedException("PLCSIM I/O 接口与 V8.0 不匹配");
        instance = create.Invoke(null, new object[] { name })
            ?? throw new InvalidOperationException("没有找到指定的本机 PLCSIM 虚拟实例");
        try
        {
            id = (uint)Value("ID");
            Check();
            Identity = "S7-PLCSIM Advanced API V8.0 · Softbus · " + name + " · ID " + id;
        }
        catch { Dispose(); throw; }
    }

    private static PropertyInfo Property(Type type, string member) =>
        type.GetProperty(member) ?? type.GetInterfaces().Select(t => t.GetProperty(member)).FirstOrDefault(p => p != null)
        ?? throw new MissingMemberException(type.FullName, member);

    private static MethodInfo Method(Type type, string member, params Type[] args) =>
        type.GetMethod(member, args) ?? type.GetInterfaces().Select(t => t.GetMethod(member, args)).FirstOrDefault(m => m != null)
        ?? throw new MissingMethodException(type.FullName, member);

    private object Value(string member) => Property(contract, member).GetValue(instance);

    private void Check()
    {
        if (disposed) throw new ObjectDisposedException(nameof(Siemens));
        if (faulted) throw new InvalidOperationException("本次 PLCSIM 会话已失效");
        if ((uint)Value("ID") != id || !String.Equals((string)Value("Name"), name, StringComparison.Ordinal))
            throw new InvalidOperationException("PLCSIM 虚拟实例身份不匹配");
        if (Value("CommunicationInterface")?.ToString() != "Softbus")
            throw new InvalidOperationException("仅允许 PLCSIM 本机 Softbus 模式，拒绝虚拟网卡或远程连接");
        if (Value("OperatingState")?.ToString() != "Run")
            throw new InvalidOperationException("指定的 PLCSIM 实例未处于 RUN");
        if ((uint)Property(input.PropertyType, "AreaSize").GetValue(input.GetValue(instance)) < InputBytes ||
            (uint)Property(output.PropertyType, "AreaSize").GetValue(output.GetValue(instance)) < OutputBytes)
            throw new InvalidOperationException("PLCSIM 过程映像容量不足");
    }

    public byte[] Read()
    {
        try
        {
            Check();
            var bytes = (byte[])readBytes.Invoke(output.GetValue(instance), new object[] { 0u, OutputBytes });
            if (bytes == null || bytes.Length != OutputBytes) throw new IOException("PLCSIM 未完整返回 QB0 至 QB15");
            return bytes;
        }
        catch { faulted = true; throw; }
    }

    public void Write(byte[] image)
    {
        if (image == null || image.Length != InputBytes) throw new ArgumentException("PLCSIM 输入必须恰为 8 字节");
        try
        {
            Check();
            uint written = (uint)writeBytes.Invoke(input.GetValue(instance), new object[] { 0u, image });
            if (written != InputBytes) throw new IOException("PLCSIM 未完整写入 IB0 至 IB7，停止交换");
        }
        catch { faulted = true; throw; }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        if (instance is IDisposable handle) handle.Dispose();
        else Method(contract, "Dispose").Invoke(instance, null);
    }
}
