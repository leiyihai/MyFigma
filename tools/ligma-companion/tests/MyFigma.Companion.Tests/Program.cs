using System.Threading;
using System.Windows.Threading;

namespace MyFigma.Companion.Tests;

public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        var filter = args.Length > 0 ? args[0] : null;
        var tests = TestRunner.Discover()
            .Where(t => filter is null || t.Name.Contains(filter, StringComparison.OrdinalIgnoreCase))
            .ToList();
        if (tests.Count == 0)
        {
            Console.Error.WriteLine("没有匹配的测试。");
            return 2;
        }

        var dispatcher = Dispatcher.CurrentDispatcher;
        SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(dispatcher));
        var failed = 0;
        var passed = 0;
        dispatcher.BeginInvoke(async () =>
        {
            try
            {
                foreach (var test in tests)
                {
                    Console.WriteLine($"RUN  {test.Name}");
                    try
                    {
                        await test.Body();
                        passed++;
                        Console.WriteLine($"PASS {test.Name}");
                    }
                    catch (Exception ex)
                    {
                        failed++;
                        Console.WriteLine($"FAIL {test.Name}: {ex.GetType().Name}: {ex.Message}");
                        if (ex.InnerException is not null)
                        {
                            Console.WriteLine($"  inner: {ex.InnerException.GetType().Name}: {ex.InnerException.Message}");
                        }
                    }
                }
            }
            finally
            {
                Console.WriteLine($"RESULT passed={passed} failed={failed}");
                dispatcher.BeginInvokeShutdown(DispatcherPriority.Background);
            }
        });
        Dispatcher.Run();
        return failed == 0 ? 0 : 1;
    }
}
