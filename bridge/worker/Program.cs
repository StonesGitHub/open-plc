using System;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 2 || (args[0] != "tia" && args[0] != "twincat" && args[0] != "tia-read"))
            throw new ArgumentException("请通过受信任的编译桥启动");
        string dir = Path.GetFullPath(args[1]);
        if (args[0] == "tia-read")
        {
            new Tia().Read(dir);
            return;
        }
        object report;
        try
        {
            var work = new Workspace(dir);
            var log = new StringBuilder(work.Source == null ? "原工程离线编译\n" : "在工程副本中应用候选源码后离线编译\n");
            bool ok = args[0] == "tia" ? new Tia().Build(work, log) : TwinCat.Build(work, log);
            string details = log.Length > 60000 ? log.ToString(0, 60000) + "\n…日志截断" : log.ToString();
            report = new {ok, log = details.Replace(dir, "<workspace>"), applied = work.Source != null};
        }
        catch (Exception ex)
        {
            var cause = ex.GetBaseException();
            report = new {error = cause.GetType().Name + " · " + cause.Message.Replace(dir, "<workspace>")};
        }
        File.WriteAllText(Path.Combine(dir, "report.json"), new JavaScriptSerializer().Serialize(report),
            new UTF8Encoding(false));
    }
}
