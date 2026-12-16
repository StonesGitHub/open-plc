using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;

// Late binding keeps the client independent of proprietary DLLs. Only bind V20,
// loaded from a trusted, local installation, never from an uploaded project.
internal sealed partial class Tia
{
    private Assembly api;
    private Type TypeOf(string name) => api.GetType("Siemens.Engineering." + name, true);

    private object Service(object target, string type)
    {
        var getService = TypeOf("IEngineeringServiceProvider").GetMethods()
            .Single(m => m.Name == "GetService" && m.IsGenericMethodDefinition && m.GetParameters().Length == 0);
        return getService.MakeGenericMethod(TypeOf(type)).Invoke(target, null);
    }

    private readonly HashSet<object> candidates = new HashSet<object>();

    private void VisitItems(IEnumerable items)
    {
        foreach (dynamic item in items)
        {
            dynamic container = Service((object)item, "HW.Features.SoftwareContainer");
            if (container != null && TypeOf("SW.PlcSoftware").IsInstanceOfType((object)container.Software))
                candidates.Add((object)container.Software);
            VisitItems((IEnumerable)item.DeviceItems);
        }
    }

    private void VisitDevices(IEnumerable devices)
    {
        foreach (dynamic device in devices) VisitItems((IEnumerable)device.DeviceItems);
    }

    private void VisitGroups(IEnumerable groups)
    {
        foreach (dynamic group in groups)
        {
            VisitDevices((IEnumerable)group.Devices);
            VisitGroups((IEnumerable)group.Groups);
        }
    }

    private static void Messages(IEnumerable messages, StringBuilder log)
    {
        foreach (dynamic message in messages)
        {
            if (log.Length > 60000) return;
            log.AppendLine($"{message.State} {message.Path} · {message.Description}");
            Messages((IEnumerable)message.Messages, log);
        }
    }

    private static Assembly LoadApi()
    {
        string file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            @"Siemens\Automation\Portal V20\PublicAPI\V20\Siemens.Engineering.dll");
        var id = AssemblyName.GetAssemblyName(file);
        if (id.Version.Major != 20 || BitConverter.ToString(id.GetPublicKeyToken()) != "D2-9E-C8-9B-AC-04-8F-84")
            throw new InvalidOperationException("需要匹配的 Siemens.Engineering V20");
        return Assembly.LoadFrom(file);
    }

    private object OpenProject(Workspace work, dynamic projects, bool readOnly)
    {
        if (readOnly)
        {
            var secondary = Enum.Parse(TypeOf("ProjectOpenMode"), "Secondary");
            return work.Zap
                ? projects.Retrieve(new FileInfo(work.Archive), new DirectoryInfo(work.Root), null, (dynamic)secondary)
                : projects.Open(new FileInfo(work.OneFile(".ap20")), null, (dynamic)secondary);
        }
        return work.Zap
            ? projects.Retrieve(new FileInfo(work.Archive), new DirectoryInfo(work.Root))
            : projects.Open(new FileInfo(work.OneFile(".ap20")));
    }

    private T WithProject<T>(Workspace work, bool readOnly, Func<object, T> action)
    {
        if (api == null) api = LoadApi();
        candidates.Clear();
        var mode = Enum.Parse(TypeOf("TiaPortalMode"), "WithoutUserInterface");
        dynamic portal = Activator.CreateInstance(TypeOf("TiaPortal"), mode);
        try
        {
            dynamic project = OpenProject(work, (object)portal.Projects, readOnly);
            try
            {
                if (readOnly && (bool)project.IsPrimary)
                    throw new InvalidOperationException("未能以只读方式打开工程");
                VisitDevices((IEnumerable)project.Devices);
                VisitDevices((IEnumerable)project.UngroupedDevicesGroup.Devices);
                VisitGroups((IEnumerable)project.DeviceGroups);
                return action((object)project);
            }
            finally { project.Close(); }
        }
        finally { ((IDisposable)portal).Dispose(); }
    }

    internal bool Build(Workspace work, StringBuilder log)
    {
        return WithProject<bool>(work, false, project =>
        {
            var selected = candidates.Where(c => work.Target.Length == 0 ||
                String.Equals((string)((dynamic)c).Name, work.Target, StringComparison.OrdinalIgnoreCase)).ToArray();
            if (selected.Length != 1)
                throw new InvalidOperationException("必须唯一确定一个 PLC 软件目标，可用名称为 " +
                    String.Join(", ", candidates.Select(c => (string)((dynamic)c).Name)));
            dynamic plc = selected[0];
            log.AppendLine($"TIA Portal V20 · {((dynamic)project).Name} / {plc.Name} · PLC 软件");
            if (work.Source != null)
            {
                string scl = Path.Combine(Path.GetDirectoryName(work.Archive), "Candidate.scl");
                File.WriteAllText(scl, work.Source, Encoding.ASCII);
                dynamic source = plc.ExternalSourceGroup.ExternalSources.CreateFromFile(
                    "OpenPlc_" + Guid.NewGuid().ToString("N"), scl);
                source.GenerateBlocksFromSource();
            }
            object compiler = Service((object)plc, "Compiler.ICompilable");
            dynamic result = TypeOf("Compiler.ICompilable").GetMethod("Compile", Type.EmptyTypes).Invoke(compiler, null);
            log.AppendLine($"{result.State} · 错误 {result.ErrorCount} · 警告 {result.WarningCount}");
            Messages((IEnumerable)result.Messages, log);
            return result.ErrorCount == 0 && (result.State.ToString() == "Success" ||
                result.State.ToString() == "Warning");
        });
    }
}
