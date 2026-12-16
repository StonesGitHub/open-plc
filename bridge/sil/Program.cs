using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Text.RegularExpressions;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding=new UTF8Encoding(false);
        try
        {
            if(args.Length!=2 || (args[0]!="tia" && args[0]!="twincat") || !Regex.IsMatch(args[1],@"\A[a-f0-9]{64}\z"))
                throw new ArgumentException("联调参数无效");
            // Serialize the command-line and HTTP paths across Windows sessions.
            using(var lease=new Mutex(true,@"Global\OpenPlcSilWorkerV1",out bool acquired))
            {
                if (!acquired)throw new InvalidOperationException("工程站已有联调任务");
                try { return Run(args); }
                finally { lease.ReleaseMutex(); }
            }
        }
        catch(Exception ex)
        {
            Console.Error.WriteLine(ex.GetBaseException().Message);
            return 2;
        }
    }
    private static int Run(string[] args)
    {
        using(IMailbox box=args[0]=="tia"?(IMailbox)new Siemens():new TwinCat())
        {
            var session=new ScanSession(box,args[1]);
            session.Begin();
            Console.WriteLine("READY "+box.Identity.Replace("\r"," ").Replace("\n"," "));
            string line;
            int index=0;
            while((line=Console.ReadLine())!=null)
            {
                if(line=="END")return 0;
                if(!Byte.TryParse(line,out byte mask))throw new InvalidDataException("需要输入位映像");
                byte output=session.Step(mask);
                Console.WriteLine("ACK "+index+" "+mask+" "+output);
                index++;
            }
        }
        return 1;
    }
}
