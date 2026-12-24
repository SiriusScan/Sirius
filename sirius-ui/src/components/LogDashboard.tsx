import React, { useState, useMemo } from 'react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/lib/ui/table';
import { Badge } from '~/components/lib/ui/badge';
import { Button } from '~/components/lib/ui/button';
import { Input } from '~/components/lib/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/lib/ui/select';
import { RefreshCw, Search, Filter, AlertTriangle, Info, Bug, AlertCircle } from 'lucide-react';
import { logService, LogEntry, LogRetrievalRequest, LogStatsResponse } from '~/services/logService';
import { api } from '~/utils/api';

interface LogDashboardProps {
  className?: string;
}

const ALL_FILTER_VALUE = '__all__';

export const LogDashboard: React.FC<LogDashboardProps> = ({ className }) => {
  const [offset, setOffset] = useState(0);
  const [limit] = useState(50);

  // Filters
  const [serviceFilter, setServiceFilter] = useState<string>(ALL_FILTER_VALUE);
  const [levelFilter, setLevelFilter] = useState<string>(ALL_FILTER_VALUE);
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Build request object
  const request: LogRetrievalRequest = useMemo(() => {
    const req: LogRetrievalRequest = {
      limit,
      offset,
    };

    if (serviceFilter && serviceFilter !== ALL_FILTER_VALUE) {
      req.service = serviceFilter;
    }
    if (levelFilter && levelFilter !== ALL_FILTER_VALUE) {
      req.level = levelFilter;
    }
    if (searchQuery.trim()) req.search = searchQuery.trim();

    return req;
  }, [serviceFilter, levelFilter, searchQuery, limit, offset]);

  const trpcListInput = useMemo(
    () => ({
      limit: request.limit,
      offset: request.offset,
      service: request.service,
      level: request.level,
      subcomponent: request.subcomponent,
      search: request.search,
    }),
    [request],
  );

  const {
    data: logsData,
    isLoading: logsLoading,
    error: logsQueryError,
    refetch: refetchLogs,
  } = api.logs.list.useQuery(trpcListInput, { refetchInterval: 10000 });

  const {
    data: stats,
    refetch: refetchStats,
  } = api.logs.stats.useQuery(undefined, { refetchInterval: 30000 });

  const logs = useMemo(
    () => (logsData?.logs ?? []) as LogEntry[],
    [logsData?.logs],
  );
  const total = logsData?.total ?? 0;
  const loading = logsLoading;
  const error = logsQueryError?.message ?? null;
  const statsTyped = stats as LogStatsResponse | null | undefined;

  // Get unique services and levels from logs and stats
  const availableServices = useMemo(() => {
    const services = new Set<string>();
    logs.forEach((log) => {
      if (log.service) services.add(log.service);
    });
    Object.keys(statsTyped?.service_stats ?? {}).forEach((service) => {
      if (service) services.add(service);
    });
    return Array.from(services).sort();
  }, [logs, statsTyped?.service_stats]);

  const availableLevels = useMemo(() => {
    const levels = new Set<string>();
    logs.forEach((log) => {
      if (log.level) levels.add(log.level);
    });
    Object.keys(statsTyped?.level_stats ?? {}).forEach((level) => {
      if (level) levels.add(level);
    });
    return Array.from(levels).sort();
  }, [logs, statsTyped?.level_stats]);

  // Handle pagination
  const handlePreviousPage = () => {
    if (offset > 0) {
      setOffset(Math.max(0, offset - limit));
    }
  };

  const handleNextPage = () => {
    if (offset + limit < total) {
      setOffset(offset + limit);
    }
  };

  // Handle refresh
  const handleRefresh = () => {
    void refetchLogs();
    void refetchStats();
  };

  // Clear filters
  const clearFilters = () => {
    setServiceFilter(ALL_FILTER_VALUE);
    setLevelFilter(ALL_FILTER_VALUE);
    setSearchQuery('');
    setOffset(0);
  };

  // Get log level icon
  const getLogLevelIcon = (level: string) => {
    switch (level) {
      case 'error':
        return <AlertCircle className="h-4 w-4" />;
      case 'warn':
        return <AlertTriangle className="h-4 w-4" />;
      case 'info':
        return <Info className="h-4 w-4" />;
      case 'debug':
        return <Bug className="h-4 w-4" />;
      default:
        return <Info className="h-4 w-4" />;
    }
  };

  return (
    <div className={`space-y-6 ${className}`}>
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">System Logs</h2>
          <p className="text-muted-foreground">
            Centralized logging system for all Sirius components
          </p>
        </div>
        <Button onClick={handleRefresh} disabled={loading} variant="outline">
          <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Stats Cards */}
      {statsTyped && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="scanner-section">
            <div className="p-4 md:p-6 pb-0">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Total Logs</h3>
            </div>
            <div className="p-4 md:p-6">
              <div className="text-2xl font-bold">{statsTyped.total_logs}</div>
            </div>
          </div>
          
          <div className="scanner-section">
            <div className="p-4 md:p-6 pb-0">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Services</h3>
            </div>
            <div className="p-4 md:p-6">
              <div className="text-2xl font-bold">{Object.keys(statsTyped?.service_stats ?? {}).length}</div>
            </div>
          </div>

          <div className="scanner-section">
            <div className="p-4 md:p-6 pb-0">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Errors</h3>
            </div>
            <div className="p-4 md:p-6">
              <div className="text-2xl font-bold text-red-500">
                {statsTyped.level_stats?.error || 0}
              </div>
            </div>
          </div>

          <div className="scanner-section">
            <div className="p-4 md:p-6 pb-0">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Warnings</h3>
            </div>
            <div className="p-4 md:p-6">
              <div className="text-2xl font-bold text-yellow-500">
                {statsTyped.level_stats?.warn || 0}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="scanner-section">
        <div className="p-4 md:p-6 pb-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400 flex items-center">
            <Filter className="h-4 w-4 mr-2" />
            Filters
          </h3>
        </div>
        <div className="p-4 md:p-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">Service</label>
              <Select
                value={serviceFilter}
                onValueChange={(value) => {
                  setServiceFilter(value);
                  setOffset(0);
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="All services" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>All services</SelectItem>
                  {availableServices.map(service => (
                    <SelectItem key={service} value={service}>
                      {service}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Level</label>
              <Select
                value={levelFilter}
                onValueChange={(value) => {
                  setLevelFilter(value);
                  setOffset(0);
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="All levels" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>All levels</SelectItem>
                  {availableLevels.map(level => (
                    <SelectItem key={level} value={level}>
                      {level}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Search</label>
              <div className="relative">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search messages..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-8"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">&nbsp;</label>
              <Button onClick={clearFilters} variant="outline" className="w-full">
                Clear Filters
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Error Alert */}
      {error && (
        <div className="mb-6 p-4 bg-red-500/20 border border-red-500/30 rounded-lg">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="h-5 w-5 text-red-400" />
            <span className="text-red-400 font-medium">Error</span>
          </div>
          <p className="text-red-300 text-sm mt-1">{error}</p>
        </div>
      )}

      {/* Logs Table */}
      <div className="scanner-section">
        <div className="p-4 md:p-6 pb-0">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-400">Log Entries</h3>
          <p className="text-muted-foreground text-sm mt-1">
            Showing {logs.length} of {total} logs
            {loading && ' (Loading...)'}
          </p>
        </div>
        <div className="p-4 md:p-6">
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Timestamp</TableHead>
                  <TableHead>Level</TableHead>
                  <TableHead>Service</TableHead>
                  <TableHead>Component</TableHead>
                  <TableHead>Message</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {logs.map((log) => (
                  <TableRow key={log.id}>
                    <TableCell className="font-mono text-sm">
                      <div>{logService.formatTimestamp(log.timestamp)}</div>
                      <div className="text-muted-foreground text-xs">
                        {logService.formatRelativeTime(log.timestamp)}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge 
                        variant={logService.getLogLevelBadgeVariant(log.level)}
                        className="flex items-center gap-1 w-fit"
                      >
                        {getLogLevelIcon(log.level)}
                        {log.level.toUpperCase()}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-sm">
                      {log.service}
                    </TableCell>
                    <TableCell className="font-mono text-sm">
                      {log.subcomponent}
                    </TableCell>
                    <TableCell>
                      <div className="max-w-md truncate" title={log.message}>
                        {log.message}
                      </div>
                      {log.metadata && Object.keys(log.metadata).length > 0 && (
                        <div className="text-xs text-muted-foreground mt-1">
                          {Object.entries(log.metadata).slice(0, 2).map(([key, value]) => (
                            <span key={key} className="mr-2">
                              {key}: {String(value)}
                            </span>
                          ))}
                          {Object.keys(log.metadata).length > 2 && '...'}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between mt-4">
            <div className="text-sm text-muted-foreground">
              Showing {offset + 1} to {Math.min(offset + limit, total)} of {total} entries
            </div>
            <div className="flex items-center space-x-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handlePreviousPage}
                disabled={offset === 0 || loading}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={handleNextPage}
                disabled={offset + limit >= total || loading}
              >
                Next
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
