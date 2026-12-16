using System;
using System.IO;
using System.Text;

internal static class TwinCat
{
    internal static bool Build(Workspace work, StringBuilder log)
    {
        work.PrepareTwinCat();
        string progId = Environment.GetEnvironmentVariable("PLC_XAE_PROGID") ?? "TcXaeShell.DTE.17.0";
        string platform = Environment.GetEnvironmentVariable("PLC_XAE_PLATFORM") ?? "TwinCAT RT (x64)";
        string configuration = Environment.GetEnvironmentVariable("PLC_XAE_CONFIG") ?? "Release";
        dynamic dte = Activator.CreateInstance(Type.GetTypeFromProgID(progId, true));
        try
        {
            dte.SuppressUI = true;
            dte.MainWindow.Visible = false;
            dte.GetObject("TcAutomationSettings").SilentMode = true;
            dynamic sln = dte.Solution;
            sln.Open(work.Solution);
            try
            {
                dynamic project = sln.Projects.Item(1);
                if (sln.Projects.Count != 1 || !String.Equals((string)project.FullName, work.SystemProject,
                    StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("XAE 未加载指定系统工程");

                dynamic system = project.Object;
                system.ConfigurationManager.ActiveTargetPlatform = platform;
                if ((string)system.ConfigurationManager.ActiveTargetPlatform != platform)
                    throw new InvalidOperationException("无法设置 TwinCAT 目标平台");
                string config = configuration + "|" + platform;
                log.AppendLine($"TwinCAT XAE · {Path.GetFileName(work.SystemProject)} · {config}");
                dynamic build = sln.SolutionBuild;
                build.BuildProject(config, (string)project.FullName, true);
                int failed = (int)build.LastBuildInfo;
                // EnvDTE.vsBuildStateDone = 3. Do not accept a stale default LastBuildInfo.
                if ((int)build.BuildState != 3) throw new InvalidOperationException("XAE 未确认构建完成");
                log.AppendLine("LastBuildInfo = " + failed);
                try
                {
                    dynamic errors = dte.ToolWindows.ErrorList.ErrorItems;
                    for (int i = 1; i <= errors.Count && log.Length < 60000; i++)
                    {
                        dynamic item = errors.Item(i);
                        log.AppendLine($"{item.ErrorLevel} {item.FileName}:{item.Line} · {item.Description}");
                    }
                }
                catch (Exception ex) { log.AppendLine("DTE 详细诊断不可用 · " + ex.Message); }
                return failed == 0;
            }
            finally { sln.Close(false); }
        }
        finally { dte.Quit(); }
    }
}
