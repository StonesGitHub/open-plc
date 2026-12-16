using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;

internal static class Program
{
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        try
        {
            if (args.Length == 0) { Checks.Run(); return 0; }
            if (args.Length != 3 || args[0] != "--iec" || !Path.IsPathFullyQualified(args[1]) ||
                args[1].StartsWith(@"\\", StringComparison.Ordinal) || !File.Exists(args[1]) ||
                !Regex.IsMatch(args[2], @"\A[a-f0-9]{64}\z"))
                throw new ArgumentException("Usage: SilChecks --iec <absolute-local-executable> <sha256>");

            using var box = new IecMailbox(args[1]);
            var session = new ScanSession(box, args[2]);
            session.Begin();
            Console.WriteLine("READY " + box.Identity);
            int index = 0;
            while (Console.ReadLine() is string line)
            {
                if (line == "END") return 0;
                if (!Byte.TryParse(line, out var mask)) throw new InvalidDataException("需要输入位映像");
                byte output = session.Step(mask);
                Console.WriteLine($"ACK {index++} {mask} {output}");
            }
            return 1;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.GetBaseException().Message);
            return 2;
        }
    }
}

// Local test utility only. The caller provides a trusted, independently built
// executable. Never register this transport in the engineering station host.
internal sealed class IecMailbox : IMailbox
{
    private readonly Process child;
    private byte[] current;
    public string Identity => "MatIEC independent test";

    internal IecMailbox(string executable)
    {
        child = Process.Start(new ProcessStartInfo(executable) {
            UseShellExecute = false,
            RedirectStandardInput = true, StandardInputEncoding = Encoding.ASCII,
            RedirectStandardOutput = true, StandardOutputEncoding = Encoding.ASCII,
        }) ?? throw new IOException("无法启动本地 IEC 测试程序");
        try
        {
            child.StandardInput.NewLine = "\n";
            child.StandardInput.AutoFlush = true;
            current = Receive();
        }
        catch { Dispose(); throw; }
    }

    private byte[] Receive()
    {
        var line = child.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(5)).GetAwaiter().GetResult();
        if (line == null) throw new EndOfStreamException("IEC 子进程没有返回应答");
        if (line.Length != 32 || !line.All(Uri.IsHexDigit)) throw new InvalidDataException("IEC 应答必须是 32 个十六进制字符");
        return Convert.FromHexString(line);
    }

    public byte[] Read() => current;

    public void Write(byte[] image)
    {
        if (image.Length != 8) throw new InvalidDataException("IEC 请求长度错误");
        child.StandardInput.WriteLine(Convert.ToHexString(image));
        current = Receive();
    }

    public void Dispose()
    {
        try
        {
            child.StandardInput.Close();
            if (!child.WaitForExit(1000))
            {
                child.Kill(entireProcessTree: true);
                child.WaitForExit(1000);
            }
        }
        finally { child.Dispose(); }
    }
}
