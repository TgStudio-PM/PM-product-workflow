const AuditExample = {
  requirements:
    'requirement_id,title\nR-01,样书借阅需登记归还期限\nR-02,管理员可导出逾期借阅\nR-03,预约到期后释放副本\n',
  cases:
    'case_id,requirement_id,scenario\nC-01,R-01,填写归还期限后提交\nC-02,R-01,留空归还期限再提交\nC-03,R-02,筛选逾期后导出\nC-04,R-99,从历史记录打开借阅详情\n',
  runs: 'case_id,version,result,evidence\nC-01,v1.2,passed,演练记录第 2 行\nC-02,v1.2,passed,\nC-03,v1.1,passed,上轮导出记录\nC-04,v1.2,blocked,历史样例尚未准备\n',
};
